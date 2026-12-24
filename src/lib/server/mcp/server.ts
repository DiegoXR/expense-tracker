import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatMinor } from '$lib/domain/money';
import type { GroupView } from '$lib/domain/types';
import type { Database } from '$lib/server/db';
import { getGroupBalances } from '$lib/server/queries/balances';
import { listExpenses } from '$lib/server/queries/expenses';
import { getGroup, listGroupsWithTotals } from '$lib/server/queries/groups';

const DEFAULT_EXPENSE_LIMIT = 20;
const MAX_EXPENSE_LIMIT = 100;

/** Every tool here only reads; nothing can change the ledger through MCP yet. */
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

function json(value: unknown): CallToolResult {
	return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

function notFound(groupId: string): CallToolResult {
	return {
		isError: true,
		content: [{ type: 'text', text: `No group with id "${groupId}". Call list_groups first.` }]
	};
}

function groupInfo(group: GroupView & { archivedAt: Date | null }) {
	return {
		id: group.id,
		name: group.name,
		currency: group.currency.code,
		archived: group.archivedAt !== null,
		archivedAt: group.archivedAt?.toISOString() ?? null
	};
}

function memberName(group: GroupView, memberId: string): string {
	return group.members.find((member) => member.id === memberId)?.person.name ?? 'Former member';
}

/**
 * A fresh MCP server bound to this request's database. The handler is
 * stateless and builds one per request, so the server holds no state of its
 * own. Amounts go out both as integer minor units (exact) and formatted (for
 * reading), so the model never has to guess a currency's decimals.
 */
export function createExpenseMcpServer(db: Database): McpServer {
	const server = new McpServer(
		{ name: 'expense-tracker', version: '0.1.0' },
		{
			instructions:
				'Shared-expense ledger. Groups have members and one currency. A positive balance ' +
				'means the group owes that member; negative means the member owes the group. ' +
				'Balances in a group always sum to zero. Use list_groups to find group ids. ' +
				'Archived groups are closed but keep their full history: list_groups includes ' +
				'them (archived: true) and every tool can read them.'
		}
	);

	server.registerTool(
		'list_groups',
		{
			title: 'List groups',
			description:
				'Groups with their currency and total spend. By default both active and archived ' +
				'groups are returned; each one says whether it is archived and since when.',
			inputSchema: z.object({
				status: z
					.enum(['all', 'active', 'archived'])
					.default('all')
					.describe('Which groups to return: all (default), only active, or only archived.')
			}),
			annotations: READ_ONLY
		},
		async ({ status }) => {
			const groups = await listGroupsWithTotals(db, { status });
			return json(
				groups.map(({ group, totalMinor, archivedAt }) => ({
					id: group.id,
					name: group.name,
					description: group.description,
					currency: group.currency.code,
					archived: archivedAt !== null,
					archivedAt: archivedAt?.toISOString() ?? null,
					totalMinor,
					total: formatMinor(totalMinor, group.currency)
				}))
			);
		}
	);

	server.registerTool(
		'get_group_balances',
		{
			title: 'Get group balances',
			description: 'Who owes and who is owed in one group, per member.',
			inputSchema: z.object({ groupId: z.string().min(1).describe('Id from list_groups.') }),
			annotations: READ_ONLY
		},
		async ({ groupId }) => {
			const group = await getGroup(db, groupId, { includeArchived: true });
			if (!group) return notFound(groupId);

			const balances = await getGroupBalances(db, groupId, group.members);
			return json({
				group: groupInfo(group),
				balances: balances.map((balance) => ({
					memberId: balance.memberId,
					name: balance.person.name,
					balanceMinor: balance.balanceMinor,
					balance: formatMinor(balance.balanceMinor, group.currency, { signed: true })
				}))
			});
		}
	);

	server.registerTool(
		'list_expenses',
		{
			title: 'List expenses',
			description: 'Most recent expenses in one group, newest first, with how each was split.',
			inputSchema: z.object({
				groupId: z.string().min(1).describe('Id from list_groups.'),
				limit: z
					.number()
					.int()
					.min(1)
					.max(MAX_EXPENSE_LIMIT)
					.default(DEFAULT_EXPENSE_LIMIT)
					.describe(`How many expenses to return, at most ${MAX_EXPENSE_LIMIT}.`)
			}),
			annotations: READ_ONLY
		},
		async ({ groupId, limit }) => {
			const group = await getGroup(db, groupId, { includeArchived: true });
			if (!group) return notFound(groupId);

			const expenses = await listExpenses(db, groupId);
			return json({
				group: groupInfo(group),
				totalCount: expenses.length,
				expenses: expenses.slice(0, limit).map((expense) => ({
					id: expense.id,
					date: expense.expenseDate,
					description: expense.description,
					notes: expense.notes,
					category: expense.category?.name ?? null,
					paidBy: memberName(group, expense.payerMemberId),
					totalMinor: expense.totalMinor,
					total: formatMinor(expense.totalMinor, group.currency),
					splits: expense.splits.map((split) => ({
						name: memberName(group, split.memberId),
						sharePct: split.sharePct,
						share: formatMinor(split.shareMinor, group.currency)
					}))
				}))
			});
		}
	);

	return server;
}

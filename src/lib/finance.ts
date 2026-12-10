import type { Balance, Expense, ExpensePayer, ExpenseSplit, GroupMember, Settlement, SuggestedDebt } from './types'

export function formatINR(value: number) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number.isFinite(value) ? value : 0)
}

export function calculateBalances(members: GroupMember[], expenses: Expense[], payers: ExpensePayer[], splits: ExpenseSplit[], settlements: Settlement[]): Balance[] {
  const activeExpenseIds = new Set(expenses.map((expense) => expense.id))
  const paidByMember = new Map<string, number>()
  const shareByMember = new Map<string, number>()
  for (const payer of payers) {
    if (activeExpenseIds.has(payer.expense_id)) paidByMember.set(payer.member_id, (paidByMember.get(payer.member_id) ?? 0) + Number(payer.amount))
  }
  for (const split of splits) {
    if (activeExpenseIds.has(split.expense_id)) shareByMember.set(split.member_id, (shareByMember.get(split.member_id) ?? 0) + Number(split.amount))
  }
  const memberIds = new Set(members.map((member) => member.id))
  const netByMember = new Map<string, number>()
  for (const member of members) netByMember.set(member.id, (paidByMember.get(member.id) ?? 0) - (shareByMember.get(member.id) ?? 0))
  for (const settlement of settlements) {
    if (!memberIds.has(settlement.from_member_id) || !memberIds.has(settlement.to_member_id)) continue
    netByMember.set(settlement.from_member_id, (netByMember.get(settlement.from_member_id) ?? 0) + Number(settlement.amount))
    netByMember.set(settlement.to_member_id, (netByMember.get(settlement.to_member_id) ?? 0) - Number(settlement.amount))
  }
  return members.map((member) => ({
    member,
    paid: Math.round((paidByMember.get(member.id) ?? 0) * 100) / 100,
    share: Math.round((shareByMember.get(member.id) ?? 0) * 100) / 100,
    net: Math.round((netByMember.get(member.id) ?? 0) * 100) / 100,
  }))
}

export function simplifyDebts(balances: Balance[]): SuggestedDebt[] {
  const creditors = balances.filter((balance) => balance.net > 0.005).map((balance) => ({ ...balance, remaining: Math.round(balance.net * 100) }))
  const debtors = balances.filter((balance) => balance.net < -0.005).map((balance) => ({ ...balance, remaining: Math.round(Math.abs(balance.net) * 100) }))
  const suggestions: SuggestedDebt[] = []
  let debtorIndex = 0
  let creditorIndex = 0
  while (debtorIndex < debtors.length && creditorIndex < creditors.length) {
    const paidCents = Math.min(debtors[debtorIndex].remaining, creditors[creditorIndex].remaining)
    if (paidCents > 0) suggestions.push({ from: debtors[debtorIndex], to: creditors[creditorIndex], amount: paidCents / 100 })
    debtors[debtorIndex].remaining -= paidCents
    creditors[creditorIndex].remaining -= paidCents
    if (!debtors[debtorIndex].remaining) debtorIndex += 1
    if (!creditors[creditorIndex].remaining) creditorIndex += 1
  }
  return suggestions
}
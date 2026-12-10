export type SplitMode = 'equal' | 'exact' | 'percentages' | 'shares' | 'itemized'

export type Profile = {
  id: string
  display_name: string
  upi_id: string | null
  created_at: string
}

export type Group = {
  id: string
  name: string
  category: string
  icon: string
  invite_code: string
  created_by: string
  created_at: string
}

export type GroupMember = {
  id: string
  group_id: string
  user_id: string | null
  display_name: string
  role: 'admin' | 'member'
  created_at: string
  upi_id?: string | null
}

export type Expense = {
  id: string
  group_id: string
  title: string
  total_amount: number
  tax_amount: number
  tip_amount: number
  expense_date: string
  category: string
  notes: string | null
  split_mode: SplitMode
  created_by: string
  updated_by: string
  created_at: string
  updated_at: string
}

export type ExpensePayer = { id: string; expense_id: string; member_id: string; amount: number }
export type ExpenseSplit = { id: string; expense_id: string; member_id: string; amount: number; shares: number | null }
export type ExpenseItem = { id: string; expense_id: string; title: string; amount: number; member_ids: string[]; position: number }
export type Settlement = { id: string; group_id: string; from_member_id: string; to_member_id: string; amount: number; created_by: string; paid_at: string }
export type ActivityEvent = { id: string; group_id: string; actor_id: string; actor_name: string; event_type: string; summary: string; expense_id: string | null; created_at: string }
export type Balance = { member: GroupMember; paid: number; share: number; net: number }
export type SuggestedDebt = { from: Balance; to: Balance; amount: number }
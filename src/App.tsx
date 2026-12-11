import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { User } from '@supabase/supabase-js'
import {
  Activity, ArrowDownLeft, ArrowLeft, ArrowRight, BarChart3, Check, ChevronDown, CircleHelp, Copy,
  Download, Home, LogOut, Plus, Receipt, Settings, ShieldCheck, Sparkles,
  Trash2, Wallet, X,
} from 'lucide-react'
import { calculateBalances, formatINR, simplifyDebts } from './lib/finance'
import { createInviteUrl, getPendingInvite, PENDING_INVITE_KEY } from './lib/invites'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import type { ActivityEvent, Balance, Expense, ExpenseItem, ExpensePayer, ExpenseSplit, Group, GroupMember, Profile, Settlement, SplitMode } from './lib/types'

type View = 'groups' | 'overview' | 'expenses' | 'balances' | 'activity'
type Toast = { text: string; error?: boolean } | null
type PayerDraft = { memberId: string; amount: string }
type LineDraft = { title: string; amount: string; memberIds: string[] }
type ExpenseDraft = { title: string; date: string; category: string; notes: string; mode: SplitMode; amount: number; tax: number; tip: number; items: LineDraft[]; entries: { memberId: string; value: number }[]; payers: { memberId: string; amount: number }[] }
const categories = ['Food', 'Travel', 'Stay', 'Tickets', 'Groceries', 'Other']
const categoryIndex: Record<string, string> = { Food: '01', Travel: '02', Stay: '03', Tickets: '04', Groceries: '05', Other: '06' }
const defaultExpenseDate = new Date().toISOString().slice(0, 10)

export default function App() {
  const [user, setUser] = useState<User | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [groups, setGroups] = useState<Group[]>([])
  const [adminGroupIds, setAdminGroupIds] = useState<string[]>([])
  const [group, setGroup] = useState<Group | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Group | null>(null)
  const [members, setMembers] = useState<GroupMember[]>([])
  const [expenses, setExpenses] = useState<Expense[]>([])
  const [payers, setPayers] = useState<ExpensePayer[]>([])
  const [splits, setSplits] = useState<ExpenseSplit[]>([])
  const [items, setItems] = useState<ExpenseItem[]>([])
  const [settlements, setSettlements] = useState<Settlement[]>([])
  const [events, setEvents] = useState<ActivityEvent[]>([])
  const [view, setView] = useState<View>('groups')
  const [modal, setModal] = useState<'group' | 'member' | 'people' | 'expense' | 'settle' | 'profile' | 'delete-group' | null>(null)
  const [editing, setEditing] = useState<Expense | null>(null)
  const [settle, setSettle] = useState<{ from: Balance; to: Balance; amount: number } | null>(null)
  const [simplified, setSimplified] = useState(true)
  const [loading, setLoading] = useState(isSupabaseConfigured)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<Toast>(null)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [pendingInvite, setPendingInvite] = useState<string | null>(() => getPendingInvite())
  const processingInvite = useRef<string | null>(null)
  const accountMenuRef = useRef<HTMLDivElement | null>(null)

  const tell = (text: string, error = false) => {
    setToast({ text, error })
    window.setTimeout(() => setToast(null), 4200)
  }
  const loadGroups = async (currentUser: User) => {
    if (!supabase) return
    const result = await supabase.from('groups').select('*, group_members!inner(id)').eq('group_members.user_id', currentUser.id).order('created_at', { ascending: false })
    if (result.error) throw result.error
    const next = (result.data ?? []) as unknown as Group[]
    setGroups(next)
    setGroup((current) => next.find((item) => item.id === current?.id) ?? null)
    const memberships = await supabase.from('group_members').select('group_id, role').eq('user_id', currentUser.id)
    if (memberships.error) throw memberships.error
    setAdminGroupIds((memberships.data ?? []).filter((membership) => membership.role === 'admin').map((membership) => membership.group_id))
  }
  const loadGroup = async (target: Group) => {
    if (!supabase) return
    const [memberResult, expenseResult, settlementResult, eventResult] = await Promise.all([
      supabase.from('group_members').select('*').eq('group_id', target.id).order('created_at'),
      supabase.from('expenses').select('*').eq('group_id', target.id).order('expense_date', { ascending: false }),
      supabase.from('settlements').select('*').eq('group_id', target.id).order('paid_at', { ascending: false }),
      supabase.from('activity_events').select('*').eq('group_id', target.id).order('created_at', { ascending: false }).limit(80),
    ])
    const firstError = memberResult.error ?? expenseResult.error ?? settlementResult.error ?? eventResult.error
    if (firstError) throw firstError
    const nextMembers = (memberResult.data ?? []) as GroupMember[]
    const userIds = nextMembers.flatMap((member) => member.user_id ? [member.user_id] : [])
    if (userIds.length) {
      const { data: profiles, error: profilesError } = await supabase.from('profiles').select('id, display_name, upi_id').in('id', userIds)
      if (profilesError) throw profilesError
      for (const member of nextMembers) {
        const memberProfile = profiles?.find((item) => item.id === member.user_id)
        if (memberProfile) {
          member.display_name = memberProfile.display_name
          member.upi_id = memberProfile.upi_id
        }
      }
    }
    const nextExpenses = (expenseResult.data ?? []) as Expense[]
    const expenseIds = nextExpenses.map((item) => item.id)
    let nextPayers: ExpensePayer[] = []
    let nextSplits: ExpenseSplit[] = []
    let nextItems: ExpenseItem[] = []
    if (expenseIds.length) {
      const [payerResult, splitResult, itemResult] = await Promise.all([
        supabase.from('expense_payers').select('*').in('expense_id', expenseIds),
        supabase.from('expense_splits').select('*').in('expense_id', expenseIds),
        supabase.from('expense_items').select('*').in('expense_id', expenseIds).order('position'),
      ])
      if (payerResult.error || splitResult.error || itemResult.error) throw payerResult.error ?? splitResult.error ?? itemResult.error
      nextPayers = (payerResult.data ?? []) as ExpensePayer[]
      nextSplits = (splitResult.data ?? []) as ExpenseSplit[]
      nextItems = (itemResult.data ?? []) as ExpenseItem[]
    }
    setMembers(nextMembers)
    setExpenses(nextExpenses)
    setPayers(nextPayers)
    setSplits(nextSplits)
    setItems(nextItems)
    setSettlements((settlementResult.data ?? []) as Settlement[])
    setEvents((eventResult.data ?? []) as ActivityEvent[])
  }

  useEffect(() => {
    if (!supabase) return
    const client = supabase
    let mounted = true
    const handleUser = async (nextUser: User | null) => {
      if (!mounted) return
      setUser(nextUser)
      if (!nextUser) {
        setProfile(null); setGroups([]); setGroup(null); setLoading(false)
        return
      }
      try {
        const { data, error } = await client.from('profiles').select('*').eq('id', nextUser.id).maybeSingle()
        if (error) throw error
        let nextProfile = data as Profile | null
        if (!nextProfile) {
          const created = await client.from('profiles').insert({ id: nextUser.id, display_name: nextUser.user_metadata.display_name ?? nextUser.user_metadata.full_name ?? nextUser.email?.split('@')[0] ?? '' }).select('*').single()
          if (created.error) throw created.error
          nextProfile = created.data as Profile
        }
        if (!mounted) return
        setProfile(nextProfile)
        await loadGroups(nextUser)
        setView('groups')
      } catch (caught) { tell(caught instanceof Error ? caught.message : 'Could not load your account.', true) }
      finally { if (mounted) setLoading(false) }
    }
    void supabase.auth.getSession().then(({ data }) => handleUser(data.session?.user ?? null))
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => { void handleUser(session?.user ?? null) })
    return () => { mounted = false; subscription.unsubscribe() }
  }, [])

  useEffect(() => {
    if (!group || !user) return
    void Promise.resolve().then(() => loadGroup(group)).catch((caught: unknown) => tell(caught instanceof Error ? caught.message : 'Could not load the group.', true))
  }, [group, user])
    useEffect(() => {
      if (!group || !user || !supabase) return
      const client = supabase
      const refresh = () => { void loadGroup(group).catch((caught: unknown) => tell(caught instanceof Error ? caught.message : 'Could not refresh the group.', true)) }
      const channel = client.channel(`ledger-${group.id}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'group_members', filter: `group_id=eq.${group.id}` }, refresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'expenses', filter: `group_id=eq.${group.id}` }, refresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'expense_payers', filter: `group_id=eq.${group.id}` }, refresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'expense_splits', filter: `group_id=eq.${group.id}` }, refresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'expense_items', filter: `group_id=eq.${group.id}` }, refresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'settlements', filter: `group_id=eq.${group.id}` }, refresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'activity_events', filter: `group_id=eq.${group.id}` }, refresh)
        .subscribe()
      return () => { void client.removeChannel(channel) }
    }, [group, user])

  useEffect(() => {
    if (!accountMenuOpen) return
    const closeMenu = (event: MouseEvent | KeyboardEvent) => {
      if ('key' in event && event.key === 'Escape') setAccountMenuOpen(false)
      if ('clientX' in event && accountMenuRef.current && !accountMenuRef.current.contains(event.target as Node)) setAccountMenuOpen(false)
    }
    document.addEventListener('mousedown', closeMenu)
    document.addEventListener('keydown', closeMenu)
    return () => {
      document.removeEventListener('mousedown', closeMenu)
      document.removeEventListener('keydown', closeMenu)
    }
  }, [accountMenuOpen])

  useEffect(() => {
    if (!pendingInvite || !user || !profile || !supabase || processingInvite.current === pendingInvite) return
    const client = supabase
    processingInvite.current = pendingInvite
    const join = async () => {
      try {
        const { data: joinedId, error } = await client.rpc('join_group_by_invite', { target_invite: pendingInvite })
        if (error) throw error
        const { data: found, error: groupError } = await client.from('groups').select('*').eq('id', joinedId).single()
        if (groupError) throw groupError
        const joined = found as Group
        await loadGroups(user)
        setGroup(joined)
        tell(`You joined ${joined.name}.`)
      } catch (caught) {
        const message = typeof caught === 'object' && caught !== null && 'message' in caught && typeof caught.message === 'string'
          ? caught.message
          : caught instanceof Error ? caught.message : 'This invite link is invalid or expired.'
        tell(message, true)
      } finally {
        try { window.localStorage.removeItem(PENDING_INVITE_KEY) } catch { /* Storage may be unavailable. */ }
        processingInvite.current = null
        setPendingInvite(null)
      }
    }
    void join()
  }, [pendingInvite, user, profile])

  const balances = useMemo(() => calculateBalances(members, expenses, payers, splits, settlements), [members, expenses, payers, splits, settlements])
  const suggestions = useMemo(() => simplifyDebts(balances), [balances])
  const totalSpend = expenses.reduce((sum, item) => sum + Number(item.total_amount), 0)
  const byCategory = categories.map((name) => ({ name, total: expenses.filter((item) => item.category === name).reduce((sum, item) => sum + Number(item.total_amount), 0) })).filter((item) => item.total > 0).sort((a, b) => b.total - a.total)
  const byMember = members.map((member) => ({ member, total: splits.filter((split) => split.member_id === member.id).reduce((sum, split) => sum + Number(split.amount), 0) })).sort((a, b) => b.total - a.total)

  const saveProfile = async (name: string, upi: string) => {
    if (!supabase || !user) return
    const displayName = name.trim()
    if (!displayName || displayName.length > 50) throw new Error('Display name must be between 1 and 50 characters.')
    const { data, error } = await supabase.from('profiles').update({ display_name: displayName, upi_id: upi.trim() || null, updated_at: new Date().toISOString() }).eq('id', user.id).select('*').single()
    if (error) throw error
    setProfile(data as Profile)
    setMembers((current) => current.map((member) => member.user_id === user.id ? { ...member, display_name: displayName, upi_id: upi.trim() || null } : member))
    setModal(null)
    tell('Profile updated.')
  }
  const createGroup = async (name: string, category: string, icon: string) => {
    if (!supabase || !user) return
    const { data: groupId, error } = await supabase.rpc('create_group_with_owner', {
      p_name: name.trim(),
      p_category: category,
      p_icon: icon,
      p_invite_code: crypto.randomUUID().replaceAll('-', '').slice(0, 12),
    })
    if (error) throw error
    const { data, error: groupError } = await supabase.from('groups').select('*').eq('id', groupId).single()
    if (groupError) throw groupError
    await loadGroups(user)
    setGroup(data as Group)
    setView('overview')
    setModal(null)
    tell('Your group is ready.')
  }
  const deleteGroup = async () => {
    if (!supabase || !deleteTarget || !user) return
    if (!adminGroupIds.includes(deleteTarget.id)) throw new Error('Only a group admin can delete this group.')
    const membership = await supabase.from('group_members').select('role').eq('group_id', deleteTarget.id).eq('user_id', user.id).maybeSingle()
    if (membership.error) throw membership.error
    if (membership.data?.role !== 'admin') throw new Error('Only a group admin can delete this group.')
    const { error } = await supabase.from('groups').delete().eq('id', deleteTarget.id)
    if (error) throw error
    const remainingGroups = groups.filter((item) => item.id !== deleteTarget.id)
    setGroups(remainingGroups)
    setAdminGroupIds((current) => current.filter((id) => id !== deleteTarget.id))
    if (group?.id === deleteTarget.id) {
      setGroup(null)
      setMembers([])
      setExpenses([])
      setPayers([])
      setSplits([])
      setItems([])
      setSettlements([])
      setEvents([])
    }
    setDeleteTarget(null)
    setView('groups')
    setModal(null)
    tell('Group and its ledger were deleted.')
  }
  const addMember = async (name: string) => {
    if (!supabase || !group) return
    const { error } = await supabase.from('group_members').insert({ group_id: group.id, display_name: name.trim(), role: 'member' })
    if (error) throw error
    await loadGroup(group); tell(`${name.trim()} was added to the group.`)
  }
  const removeMember = async (member: GroupMember) => {
    if (!supabase || !group) return
    if (member.user_id === user?.id) throw new Error('Use Leave group to remove yourself.')
    const isUsed = payers.some((payer) => payer.member_id === member.id)
      || splits.some((split) => split.member_id === member.id)
      || settlements.some((settlement) => settlement.from_member_id === member.id || settlement.to_member_id === member.id)
    if (isUsed) throw new Error('This person cannot be removed while they have expenses or settlements in the ledger.')
    const { error } = await supabase.from('group_members').delete().eq('id', member.id)
    if (error) throw error
    await loadGroup(group); tell(`${member.display_name} was removed from the group.`)
  }
  const leaveGroup = async () => {
    if (!supabase || !group || !user) return
    const membership = members.find((member) => member.user_id === user.id)
    if (!membership) throw new Error('You are not a member of this group.')
    if (membership.role === 'admin') throw new Error('The group admin must delete the group or transfer ownership.')
    const isUsed = payers.some((payer) => payer.member_id === membership.id)
      || splits.some((split) => split.member_id === membership.id)
      || settlements.some((settlement) => settlement.from_member_id === membership.id || settlement.to_member_id === membership.id)
    if (isUsed) throw new Error('You cannot leave while your expenses or settlements are still in the ledger.')
    const { error } = await supabase.from('group_members').delete().eq('id', membership.id).eq('user_id', user.id)
    if (error) throw error
    setGroups((current) => current.filter((item) => item.id !== group.id))
    setAdminGroupIds((current) => current.filter((id) => id !== group.id))
    setGroup(null); setMembers([]); setExpenses([]); setPayers([]); setSplits([]); setItems([]); setSettlements([]); setEvents([])
    setModal(null); setView('groups'); tell(`You left ${group.name}.`)
  }
  const logEvent = async (summary: string, type: ActivityEvent['event_type'], expenseId?: string) => {
    if (!supabase || !user || !group) return
    const { error } = await supabase.from('activity_events').insert({ group_id: group.id, actor_id: user.id, actor_name: profile?.display_name ?? user.email ?? 'Member', event_type: type, summary, expense_id: expenseId ?? null })
    if (error) throw error
  }
  const saveExpense = async (draft: ExpenseDraft) => {
    if (!supabase || !group || !user) return
    const splitRows = computeExpenseSplits(draft)
    const record = { group_id: group.id, title: draft.title.trim(), total_amount: draft.amount, tax_amount: draft.tax, tip_amount: draft.tip, expense_date: draft.date, category: draft.category, notes: draft.notes.trim() || null, split_mode: draft.mode, created_by: editing?.created_by ?? user.id, updated_by: user.id }
    let expenseId = editing?.id
    if (expenseId) {
      const updated = await supabase.from('expenses').update(record).eq('id', expenseId)
      if (updated.error) throw updated.error
      const removedSplits = await supabase.from('expense_splits').delete().eq('expense_id', expenseId)
      if (removedSplits.error) throw removedSplits.error
      const removedPayers = await supabase.from('expense_payers').delete().eq('expense_id', expenseId)
      if (removedPayers.error) throw removedPayers.error
      const removedItems = await supabase.from('expense_items').delete().eq('expense_id', expenseId)
      if (removedItems.error) throw removedItems.error
    } else {
      const created = await supabase.from('expenses').insert(record).select('id').single()
      if (created.error) throw created.error
      expenseId = created.data.id as string
    }
    const splitResult = await supabase.from('expense_splits').insert(splitRows.map((row) => ({ ...row, expense_id: expenseId, group_id: group.id })))
    if (splitResult.error) throw splitResult.error
    const payerResult = await supabase.from('expense_payers').insert(draft.payers.map((row) => ({ expense_id: expenseId, group_id: group.id, member_id: row.memberId, amount: row.amount })))
    if (payerResult.error) throw payerResult.error
    if (draft.items.length) {
      const itemResult = await supabase.from('expense_items').insert(draft.items.map((item, position) => ({ expense_id: expenseId, group_id: group.id, title: item.title.trim(), amount: Number(item.amount), member_ids: item.memberIds, position })))
      if (itemResult.error) throw itemResult.error
    }
    await logEvent(`${editing ? 'Edited' : 'Added'} “${draft.title.trim()}” · ${formatINR(draft.amount)}`, editing ? 'expense_updated' : 'expense_created', expenseId)
    await loadGroup(group); setModal(null); setEditing(null); tell(editing ? 'Expense updated.' : 'Expense added.')
  }
  const deleteExpense = async (expense: Expense) => {
    if (!supabase || !group || !window.confirm(`Delete “${expense.title}”? This cannot be undone.`)) return
    const { error } = await supabase.from('expenses').delete().eq('id', expense.id)
    if (error) return tell(error.message, true)
    await logEvent(`Deleted “${expense.title}”`, 'expense_deleted', expense.id)
    await loadGroup(group); tell('Expense deleted.')
  }
  const createSettlement = async (amount: number, fromId: string, toId: string) => {
    if (!supabase || !group || !user) return
    const { error } = await supabase.from('settlements').insert({ group_id: group.id, from_member_id: fromId, to_member_id: toId, amount, created_by: user.id })
    if (error) throw error
    const from = members.find((item) => item.id === fromId)?.display_name ?? 'A member'
    const to = members.find((item) => item.id === toId)?.display_name ?? 'a member'
    await logEvent(`${from} paid ${to} ${formatINR(amount)}`, 'settlement_created')
    await loadGroup(group); setModal(null); tell('Settlement recorded.')
  }
  const exportCsv = () => {
    if (!group) return
    const rows: (string | number)[][] = [['Type', 'Date', 'Title', 'Category', 'Paid by', 'Amount', 'Member', 'Share', 'Notes']]
    for (const expense of expenses) {
      const paidBy = payers.filter((item) => item.expense_id === expense.id).map((payer) => `${members.find((member) => member.id === payer.member_id)?.display_name ?? 'Member'} ${payer.amount}`).join(' + ')
      for (const split of splits.filter((item) => item.expense_id === expense.id)) rows.push(['Expense', expense.expense_date, expense.title, expense.category, paidBy, expense.total_amount, members.find((item) => item.id === split.member_id)?.display_name ?? 'Member', split.amount, expense.notes ?? ''])
    }
    for (const balance of balances) rows.push(['Balance', '', '', '', '', '', balance.member.display_name, balance.net.toFixed(2), 'Positive means owed'])
    const csv = rows.map((row) => row.map((field) => `"${String(field).replaceAll('"', '""')}"`).join(',')).join('\r\n')
    const objectUrl = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a'); link.href = objectUrl; link.download = `${group.name.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-')}-expenses.csv`; link.click(); URL.revokeObjectURL(objectUrl)
  }
  const copyInvite = () => {
    if (!group) return
    void navigator.clipboard.writeText(createInviteUrl(window.location.origin, group.invite_code)).then(() => tell('Invite link copied.')).catch(() => tell('Could not access the clipboard.', true))
  }
  const signOut = async () => { await supabase?.auth.signOut() }
  const currentMembership = members.find((member) => member.user_id === user?.id)

  if (!isSupabaseConfigured) return <SetupScreen />
  if (loading) return <div className="loading-screen"><span className="brand-mark">s.</span><span>Getting your ledger ready</span></div>
  if (!user) return <AuthScreen email={email} setEmail={setEmail} busy={busy} setBusy={setBusy} tell={tell} />
  if (!profile?.display_name) return <ProfileSetup busy={busy} setBusy={setBusy} onSave={saveProfile} />

  return <div className={view === 'groups' ? 'app-shell app-shell-hub' : 'app-shell'}>
    <aside className="sidebar">
      <a className="brand" href={import.meta.env.BASE_URL}>
        <span className="brand-mark">s.</span><span>split<span className="brand-light">Dumb</span></span>
      </a>
      <div className="workspace-label"><span className="group-avatar">{group?.icon ?? '◎'}</span><span className="group-switcher-label"><small>WORKSPACE</small><strong>{view === 'groups' ? 'All groups' : group?.name ?? 'Your groups'}</strong></span></div>
      <div className="side-label">MENU</div>
      <nav className="desktop-nav"><Nav active={view === 'groups'} icon={<Home size={17} />} label="Groups" onClick={() => setView('groups')} />{view !== 'groups' && group && <><Nav active={view === 'overview'} icon={<Home size={17} />} label="Overview" onClick={() => setView('overview')} /><Nav active={view === 'expenses'} icon={<Receipt size={17} />} label="Expenses" count={expenses.length} onClick={() => setView('expenses')} /><Nav active={view === 'balances'} icon={<Wallet size={17} />} label="Balances" onClick={() => setView('balances')} /><Nav active={view === 'activity'} icon={<Activity size={17} />} label="Activity" onClick={() => setView('activity')} /></>}</nav>
      <div className="side-label groups-label">YOUR GROUPS <button title="Create group" onClick={() => setModal('group')}><Plus size={15} /></button></div>
      <div className="group-list">{groups.map((item) => <button key={item.id} className={`group-list-item ${item.id === group?.id ? 'selected' : ''}`} onClick={() => { setGroup(item); setView('overview') }}><span>{item.icon || '◌'}</span>{item.name}</button>)}{!groups.length && <span className="muted small empty-groups">No groups yet</span>}</div>
      <div className="sidebar-spacer" /><div className="sidebar-bottom"><div className="profile-row"><span className="avatar">{profile.display_name.slice(0, 1).toUpperCase()}</span><div><strong>{profile.display_name}</strong><small>{profile.upi_id || user.email}</small></div><button title="Sign out" onClick={() => void signOut()}><LogOut size={16} /></button></div><div className="free-note"><ShieldCheck size={14} /> Ad-free, always.</div></div>
    </aside>
    <main className="main-area">
      <header className="topbar">
        {view === 'groups' ? <div className="breadcrumb"><span>splitDumb</span><ArrowRight size={13} /><strong>Groups</strong></div> : <button className="breadcrumb breadcrumb-back" onClick={() => setView('groups')} aria-label="Back to Groups"><ArrowLeft size={15} /><strong>Groups</strong><ArrowRight size={13} /><span>{group?.name ?? 'Group'}</span></button>}
        <div className="topbar-actions">
          {group && <button className="icon-button" title="Export group CSV" onClick={exportCsv}><Download size={17} /></button>}
          <div className="account-menu" ref={accountMenuRef}>
            <button className="account-trigger" aria-haspopup="menu" aria-expanded={accountMenuOpen} onClick={() => setAccountMenuOpen((open) => !open)}><span className="avatar account-avatar">{profile.display_name.slice(0, 1).toUpperCase()}</span><strong>{profile.display_name}</strong><ChevronDown size={14} /></button>
            {accountMenuOpen && <div className="account-popover" role="menu"><div className="account-popover-profile"><strong>{profile.display_name}</strong><small>{user.email}</small></div><button role="menuitem" onClick={() => { setAccountMenuOpen(false); setModal('profile') }}><Settings size={15} /> Account settings</button><button role="menuitem" onClick={() => { setAccountMenuOpen(false); void signOut() }}><LogOut size={15} /> Sign out</button></div>}
          </div>
        </div>
      </header>
      {view === 'groups' ? <GroupsHub groups={groups} adminGroupIds={adminGroupIds} onCreate={() => setModal('group')} onSelect={(item) => { setGroup(item); setView('overview') }} onDelete={(item) => { setDeleteTarget(item); setModal('delete-group') }} /> : !group ? <EmptyGroups onCreate={() => setModal('group')} /> : <>
        <section className="page-heading"><div><p className="eyebrow">{group.category || 'GROUP LEDGER'} <span className="eyebrow-dot" /> {members.length} {members.length === 1 ? 'member' : 'members'}</p><h1>{view === 'overview' ? 'The group tab.' : view === 'expenses' ? 'Every expense.' : view === 'balances' ? 'Settle the tab.' : 'The paper trail.'}</h1><p className="heading-sub">{view === 'overview' ? 'Good company. Clear numbers. No awkward maths.' : view === 'balances' ? 'A few clean transfers, and you’re square.' : group.name}</p></div><button className="outline-button invite-button" onClick={copyInvite}><Plus size={15} /> Invite friends</button></section>
        {view === 'overview' && <><button className="overview-people-bar" onClick={() => setModal('people')} aria-label={`Open group people, ${members.length} ${members.length === 1 ? 'person' : 'people'}`}><span className="overview-people-avatars">{members.slice(0, 4).map((member) => <span key={member.id}>{member.display_name.slice(0, 1).toUpperCase()}</span>)}</span><span><small>GROUP PEOPLE</small><strong>{members.length} {members.length === 1 ? 'person' : 'people'}</strong></span><span className="overview-people-action">Manage <ArrowRight size={14} /></span></button><Overview total={totalSpend} expenses={expenses} balances={balances} debts={suggestions} categories={byCategory} members={members} splits={splits} onAdd={() => setModal('expense')} onAll={() => setView('expenses')} onBalances={() => setView('balances')} /><Analytics categories={byCategory} memberSpend={byMember} total={totalSpend} /></>}
        {view === 'expenses' && <ExpenseList expenses={expenses} members={members} payers={payers} onAdd={() => setModal('expense')} onEdit={(item) => { setEditing(item); setModal('expense') }} onDelete={(item) => void deleteExpense(item)} />}
        {view === 'balances' && <BalancesView balances={balances} debts={suggestions} simplified={simplified} setSimplified={setSimplified} onSettle={(from, to, amount) => { setSettle({ from, to, amount }); setModal('settle') }} />}
        {view === 'activity' && <ActivityView events={events} expenses={expenses} />}
        <section className="member-strip"><div><span className="eyebrow">THE CREW</span><h2>In this group</h2>{currentMembership?.role === 'admin' && <button className="delete-group-button" onClick={() => { setDeleteTarget(group); setModal('delete-group') }}><Trash2 size={13} /> Delete group</button>}</div><div className="member-pills">{members.map((member) => <span className="member-pill" key={member.id}><span className="member-dot">{member.display_name.slice(0, 1).toUpperCase()}</span>{member.display_name}{!member.user_id && <small> · invite pending</small>}</span>)}<button className="add-member-pill" onClick={() => setModal('member')}><Plus size={14} /> Add person</button></div></section>
      </>}
    </main>
    {view === 'groups' && groups.length > 0 && <nav className="mobile-nav mobile-nav-hub" aria-label="Group actions"><button className="mobile-add mobile-add-hub" aria-label="Create group" onClick={() => setModal('group')}><Plus size={22} /></button></nav>}
    {view !== 'groups' && <nav className="mobile-nav" aria-label="Main navigation"><Nav active={view === 'overview'} icon={<Home size={19} />} label="Overview" onClick={() => setView('overview')} /><Nav active={view === 'expenses'} icon={<Receipt size={19} />} label="Expenses" onClick={() => setView('expenses')} /><button className="mobile-add" aria-label="Add expense" onClick={() => setModal('expense')}><Plus size={22} /></button><Nav active={view === 'balances'} icon={<Wallet size={19} />} label="Balances" onClick={() => setView('balances')} /><Nav active={view === 'activity'} icon={<Activity size={19} />} label="Activity" onClick={() => setView('activity')} /></nav>}
    {modal === 'group' && <Dialog title="Start a group" onClose={() => setModal(null)}><GroupForm busy={busy} setBusy={setBusy} onSubmit={createGroup} /></Dialog>}
    {modal === 'member' && <Dialog title="Add a friend" onClose={() => setModal(null)}><MemberForm busy={busy} setBusy={setBusy} onSubmit={addMember} /></Dialog>}
    {modal === 'people' && group && <Dialog title="Manage group" onClose={() => setModal(null)}><PeopleManager members={members} currentMemberId={members.find((member) => member.user_id === user?.id)?.id} isAdmin={currentMembership?.role === 'admin'} busy={busy} setBusy={setBusy} onAdd={addMember} onRemove={removeMember} onLeave={leaveGroup} onCopyInvite={copyInvite} /></Dialog>}
    {modal === 'expense' && <Dialog title={editing ? 'Edit expense' : 'Add an expense'} wide onClose={() => { setModal(null); setEditing(null) }}><ExpenseForm members={members} expense={editing} payers={payers.filter((item) => item.expense_id === editing?.id)} splits={splits.filter((item) => item.expense_id === editing?.id)} items={items.filter((item) => item.expense_id === editing?.id)} busy={busy} setBusy={setBusy} onSubmit={saveExpense} /></Dialog>}
    {modal === 'settle' && settle && <Dialog title="Settle up" onClose={() => setModal(null)}><SettleForm target={settle} busy={busy} setBusy={setBusy} onSubmit={createSettlement} /></Dialog>}
    {modal === 'profile' && <Dialog title="Account settings" onClose={() => setModal(null)}><ProfileEditor profile={profile} busy={busy} setBusy={setBusy} onSubmit={saveProfile} /></Dialog>}
    {modal === 'delete-group' && deleteTarget && <Dialog title="Delete group" onClose={() => { setModal(null); setDeleteTarget(null) }}><DeleteGroupForm groupName={deleteTarget.name} busy={busy} setBusy={setBusy} onSubmit={deleteGroup} /></Dialog>}
    {toast && <div className={`toast ${toast.error ? 'error' : ''}`}><span>{toast.error ? <CircleHelp size={15} /> : <Check size={15} />}</span>{toast.text}<button onClick={() => setToast(null)} aria-label="Dismiss"><X size={15} /></button></div>}
  </div>
}

function Nav({ active, icon, label, count, onClick }: { active: boolean; icon: ReactNode; label: string; count?: number; onClick: () => void }) {
  return <button className={`nav-button ${active ? 'active' : ''}`} onClick={onClick}>{icon}<span>{label}</span>{count !== undefined && count > 0 && <small>{count}</small>}</button>
}
function Dialog({ title, children, onClose, wide = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => { const close = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }; window.addEventListener('keydown', close); return () => window.removeEventListener('keydown', close) }, [onClose])
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><section className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}><div className="modal-heading"><div><span className="eyebrow">SPLITDUMB LEDGER</span><h2>{title}</h2></div><button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={18} /></button></div>{children}</section></div>
}
function ProfileEditor({ profile, onSubmit, busy, setBusy }: { profile: Profile; onSubmit: (name: string, upi: string) => Promise<void>; busy: boolean; setBusy: (value: boolean) => void }) {
  const [name, setName] = useState(profile.display_name)
  const [upi, setUpi] = useState(profile.upi_id ?? '')
  const [error, setError] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const displayName = name.trim()
    if (!displayName || displayName.length > 50) {
      setError('Display name must be between 1 and 50 characters.')
      return
    }
    setBusy(true)
    setError('')
    try { await onSubmit(displayName, upi) }
    catch (caught) {
      const backendMessage = typeof caught === 'object' && caught !== null && 'message' in caught && typeof caught.message === 'string' ? caught.message : null
      setError(backendMessage ?? (caught instanceof Error ? caught.message : 'Could not update your profile.'))
    } finally { setBusy(false) }
  }
  return <form className="modal-form" onSubmit={(event) => void submit(event)}>
    <label htmlFor="account-display-name">Display name</label>
    <input id="account-display-name" autoFocus required maxLength={50} value={name} onChange={(event) => setName(event.target.value)} placeholder="What should friends call you?" />
    <label htmlFor="account-upi">UPI ID <span>OPTIONAL</span></label>
    <input id="account-upi" maxLength={120} value={upi} onChange={(event) => setUpi(event.target.value)} placeholder="name@bank" />
    <p className="field-note">Your name and UPI details update across your groups.</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="primary-button full-button" disabled={busy}>{busy ? 'Saving…' : 'Save profile'} <Check size={15} /></button>
  </form>
}
function DeleteGroupForm({ groupName, onSubmit, busy, setBusy }: { groupName: string; onSubmit: () => Promise<void>; busy: boolean; setBusy: (value: boolean) => void }) {
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (confirmation !== groupName) {
      setError('Type the group name exactly to confirm deletion.')
      return
    }
    setBusy(true)
    setError('')
    try { await onSubmit() }
    catch (caught) {
      const backendMessage = typeof caught === 'object' && caught !== null && 'message' in caught && typeof caught.message === 'string' ? caught.message : null
      setError(backendMessage ?? (caught instanceof Error ? caught.message : 'Could not delete the group.'))
    } finally { setBusy(false) }
  }
  return <form className="modal-form" onSubmit={(event) => void submit(event)}>
    <p className="delete-warning"><Trash2 size={17} /> This permanently deletes <strong>{groupName}</strong> and all its expenses, splits, settlements, and members. This can’t be undone.</p>
    <label htmlFor="confirm-group-name">Type <strong>{groupName}</strong> to confirm</label>
    <input id="confirm-group-name" autoFocus required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="danger-button full-button" disabled={busy || confirmation !== groupName}>{busy ? 'Deleting…' : 'Delete permanently'} <Trash2 size={15} /></button>
  </form>
}
function SetupScreen() {
  return <main className="setup-screen"><a className="brand" href="/"><span className="brand-mark">s.</span><span>split<span className="brand-light">Dumb</span></span></a><div className="setup-card"><span className="setup-icon"><Settings size={22} /></span><span className="eyebrow">ONE QUICK SETUP</span><h1>Connect your ledger.</h1><p>splitDumb keeps group data in your Supabase project. Add your project URL and anon key to the local environment, then restart Vite.</p><div className="env-lines"><code>VITE_SUPABASE_URL=https://...</code><code>VITE_SUPABASE_ANON_KEY=...</code></div><a href="https://supabase.com/dashboard" target="_blank" rel="noreferrer" className="primary-button">Open Supabase <ArrowRight size={15} /></a></div><p className="setup-foot"><ShieldCheck size={14} /> Your own database. No ads. No data resale.</p></main>
}
function AuthScreen({ email, setEmail, busy, setBusy, tell }: { email: string; setEmail: (value: string) => void; busy: boolean; setBusy: (value: boolean) => void; tell: (text: string, error?: boolean) => void }) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const redirectUrl = `${window.location.origin}${import.meta.env.BASE_URL}`

  const google = async () => {
    if (!supabase) return
    setBusy(true)
    setError('')
    const { error: authError } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirectUrl } })
    if (authError) { setError('Google sign-in didn’t complete. Please try again.'); tell(authError.message, true); setBusy(false) }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!supabase) return
    setError('')
    setMessage('')
    if (mode === 'signup' && password.length < 8) {
      setError('Choose a password with at least 8 characters.')
      return
    }
    setBusy(true)
    try {
      if (mode === 'signin') {
        const { error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
        if (authError) {
          const message = authError.message.toLowerCase()
          setError(message.includes('invalid login credentials') || message.includes('invalid credentials')
            ? 'That email and password don’t match. Check them and try again.'
            : authError.message)
        }
      } else {
        const { data, error: authError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: redirectUrl, data: { display_name: displayName.trim() } },
        })
        if (authError) {
          const message = authError.message.toLowerCase()
          setError(message.includes('password') && (message.includes('short') || message.includes('least'))
            ? 'Choose a longer password and try again.'
            : authError.message)
        } else if (data.session) {
          setMessage('Your account is ready. Taking you to your groups…')
        } else {
          setMessage('Account created. Check your inbox to confirm your email, then sign in.')
          setMode('signin')
          setPassword('')
        }
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Something went wrong. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return <main className="auth-screen"><div className="auth-aside"><a className="brand" href={import.meta.env.BASE_URL}>
    <span className="brand-mark">s.</span><span>split<span className="brand-light">Dumb</span></span>
  </a><div className="auth-statement"><span className="eyebrow">GOOD TIMES, CLEAR TABS</span><h1>Friends first.<br /><em>Maths sorted.</em></h1><p>A lighter way to split trips, dinners, rent and everything in between.</p><div className="auth-aside-note"><span>FREE FOREVER</span><span>NO ADS, NO NOISE</span><span>INR, BY DEFAULT</span></div></div><div className="auth-aside-doodle">01 <span>∞</span> 02</div></div><section className="auth-form-side"><div className="auth-form-wrap"><span className="eyebrow">YOUR ACCOUNT, YOUR CALL</span><h2>{mode === 'signin' ? 'Welcome to the group.' : 'Make yourself at home.'}</h2><p>{mode === 'signin' ? 'Sign in to pick up where the good times left off.' : 'A name, an email, and you’re in.'}</p><button className="oauth-button" onClick={() => void google()} disabled={busy}><span className="google-glyph">G</span> Continue with Google</button><div className="form-divider"><span />or use email<span /></div><form onSubmit={(event) => void submit(event)}>{mode === 'signup' && <><label htmlFor="auth-display-name">Display name</label><input id="auth-display-name" autoComplete="name" required maxLength={70} placeholder="What should friends call you?" value={displayName} onChange={(event) => setDisplayName(event.target.value)} /> </>}<label htmlFor="auth-email">Email address</label><input id="auth-email" type="email" autoComplete="email" required placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} /><label htmlFor="auth-password">Password</label><input id="auth-password" type="password" autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} required placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'} value={password} onChange={(event) => setPassword(event.target.value)} />{error && <p className="form-error auth-inline-message" role="alert">{error}</p>}{message && <p className="auth-success-message" role="status">{message}</p>}<button className="primary-button full-button" disabled={busy}>{busy ? (mode === 'signin' ? 'Signing in…' : 'Creating account…') : mode === 'signin' ? 'Sign in' : 'Create account'} <ArrowRight size={16} /></button><button type="button" className="auth-mode-toggle" onClick={() => { setMode((current) => current === 'signin' ? 'signup' : 'signin'); setError(''); setMessage('') }}>{mode === 'signin' ? 'New to splitDumb? Create an account' : 'Already have an account? Sign in'}</button></form></div></section></main>
}
function ProfileSetup({ onSave, busy, setBusy }: { onSave: (name: string, upi: string) => Promise<void>; busy: boolean; setBusy: (value: boolean) => void }) {
  const [name, setName] = useState('')
  const [upi, setUpi] = useState('')
  const [error, setError] = useState('')
  const submit = async (event: FormEvent) => { event.preventDefault(); setBusy(true); setError(''); try { await onSave(name, upi) } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save your profile.') } finally { setBusy(false) } }
  return <main className="profile-setup"><a className="brand" href="/"><span className="brand-mark">s.</span><span>split<span className="brand-light">Dumb</span></span></a><form className="profile-card" onSubmit={(event) => void submit(event)}><span className="eyebrow">MAKE IT YOURS</span><h1>First, the name<br />on the tab.</h1><p>Friends will see this in groups. Add a UPI ID if you’d like to receive payments directly.</p><label htmlFor="profile-name">Display name</label><input id="profile-name" required maxLength={70} value={name} onChange={(event) => setName(event.target.value)} placeholder="What should friends call you?" /><label htmlFor="profile-upi">UPI ID <span>OPTIONAL</span></label><input id="profile-upi" maxLength={120} value={upi} onChange={(event) => setUpi(event.target.value)} placeholder="name@bank" /><small className="field-note">Your UPI ID is only shown when someone settles with you.</small>{error && <p className="form-error">{error}</p>}<button className="primary-button full-button" disabled={busy}>{busy ? 'Saving…' : 'Save my profile'} <ArrowRight size={16} /></button></form></main>
}
function GroupsHub({ groups, adminGroupIds, onCreate, onSelect, onDelete }: { groups: Group[]; adminGroupIds: string[]; onCreate: () => void; onSelect: (group: Group) => void; onDelete: (group: Group) => void }) {
  return <section className="groups-hub">
    <div className="groups-hub-heading"><div><p className="eyebrow">YOUR WORKSPACES</p><h1>Choose a group.</h1><p>Open a ledger or start a new one.</p></div><button className="primary-button groups-create-button" onClick={onCreate}><Plus size={16} /> Create group</button></div>
    {groups.length ? <div className="group-card-grid">{groups.map((item) => <article key={item.id} className="group-card"><button className="group-card-open" onClick={() => onSelect(item)}><span className="group-card-icon">{item.icon || '◌'}</span><span className="group-card-copy"><small>{item.category || 'GROUP LEDGER'}</small><strong>{item.name}</strong><span>Open ledger <ArrowRight size={14} /></span></span></button>{adminGroupIds.includes(item.id) && <button className="group-card-delete" aria-label={`Delete ${item.name}`} title={`Delete ${item.name}`} onClick={() => onDelete(item)}><Trash2 size={15} /></button>}</article>)}</div> : <div className="groups-hub-empty"><div className="empty-illustration"><div className="empty-ticket"><span>TRIP NO.</span><strong>001</strong><small>YOUR PEOPLE<br />YOUR TAB</small></div><span className="empty-spark">✳</span></div><div><span className="eyebrow">THE TABLE IS SET</span><h2>Make a group of your own.</h2><p>Weekend away, dinner club, flatmates. Give your crew one place to keep the numbers straight.</p><button className="primary-button" onClick={onCreate}><Plus size={16} /> Create your first group</button></div></div>}
  </section>
}
function EmptyGroups({ onCreate }: { onCreate: () => void }) {
  return <section className="empty-groups-page"><div className="empty-illustration"><div className="empty-ticket"><span>TRIP NO.</span><strong>001</strong><small>YOUR PEOPLE<br />YOUR TAB</small></div><span className="empty-spark">✳</span></div><span className="eyebrow">THE TABLE IS SET</span><h1>Make a group<br />of your own.</h1><p>Weekend away, dinner club, flatmates. Give your crew one place to keep the numbers straight.</p><button className="primary-button" onClick={onCreate}><Plus size={16} /> Create your first group</button></section>
}
function GroupForm({ onSubmit, busy, setBusy }: { onSubmit: (name: string, category: string, icon: string) => Promise<void>; busy: boolean; setBusy: (value: boolean) => void }) {
  const [name, setName] = useState('')
  const [category, setCategory] = useState('Trip')
  const [error, setError] = useState('')
  const submit = async (event: FormEvent) => { event.preventDefault(); setBusy(true); setError(''); const icon = category === 'Trip' ? '✈' : category === 'Home' ? '⌂' : category === 'Dinner' ? '◉' : '◎'; try { await onSubmit(name, category, icon) } catch (caught) { const backendMessage = typeof caught === 'object' && caught !== null && 'message' in caught && typeof caught.message === 'string' ? caught.message : null; setError(backendMessage ?? (caught instanceof Error ? caught.message : 'Could not create the group.')) } finally { setBusy(false) } }
  return <form className="modal-form" onSubmit={(event) => void submit(event)}><label htmlFor="group-name">Group name</label><input id="group-name" autoFocus required maxLength={60} placeholder="e.g. Goa weekend" value={name} onChange={(event) => setName(event.target.value)} /><label htmlFor="group-category">A little about it</label><select id="group-category" value={category} onChange={(event) => setCategory(event.target.value)}><option>Trip</option><option>Home</option><option>Dinner</option><option>Other</option></select><p className="field-note">Invite everyone now, or add placeholder members and log expenses first.</p>{error && <p className="form-error">{error}</p>}<button className="primary-button full-button" disabled={busy}>{busy ? 'Creating…' : 'Create group'} <ArrowRight size={16} /></button></form>
}
function PeopleManager({ members, currentMemberId, isAdmin, onAdd, onRemove, onLeave, onCopyInvite, busy, setBusy }: { members: GroupMember[]; currentMemberId?: string; isAdmin: boolean; onAdd: (name: string) => Promise<void>; onRemove: (member: GroupMember) => Promise<void>; onLeave: () => Promise<void>; onCopyInvite: () => void; busy: boolean; setBusy: (value: boolean) => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!name.trim()) return
    setBusy(true); setError('')
    try { await onAdd(name); setName('') }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not add this person.') }
    finally { setBusy(false) }
  }
  const remove = async (member: GroupMember) => {
    if (!window.confirm(`Remove ${member.display_name} from this group?`)) return
    setBusy(true); setError('')
    try { await onRemove(member) }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not remove this person.') }
    finally { setBusy(false) }
  }
  const leave = async () => {
    if (!window.confirm('Leave this group?')) return
    setBusy(true); setError('')
    try { await onLeave() }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not leave this group.') }
    finally { setBusy(false) }
  }
  return <div className="people-manager">
    <button className="copy-invite-button" type="button" onClick={onCopyInvite}><Copy size={15} /> Copy invite link</button>
    {isAdmin && <form className="people-add-form" onSubmit={(event) => void submit(event)}><label htmlFor="people-name">Add a person</label><div><input id="people-name" required maxLength={70} value={name} onChange={(event) => setName(event.target.value)} placeholder="Their name" /><button className="primary-button" disabled={busy}><Plus size={15} /> Add</button></div></form>}
    <div className="people-list">{members.map((member) => <div className="people-row" key={member.id}><span className="member-dot">{member.display_name.slice(0, 1).toUpperCase()}</span><span><strong>{member.display_name}</strong><small>{member.role === 'admin' ? 'Admin' : member.user_id ? 'Member' : 'Invite pending'}</small></span>{isAdmin && member.id !== currentMemberId && <button className="people-remove" aria-label={`Remove ${member.display_name}`} onClick={() => void remove(member)}><X size={15} /></button>}</div>)}</div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {!isAdmin && <button className="danger-button full-button" disabled={busy} onClick={() => void leave()}><LogOut size={15} /> Leave group</button>}
  </div>
}
function MemberForm({ onSubmit, busy, setBusy }: { onSubmit: (name: string) => Promise<void>; busy: boolean; setBusy: (value: boolean) => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const submit = async (event: FormEvent) => { event.preventDefault(); setBusy(true); setError(''); try { await onSubmit(name) } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not add this person.') } finally { setBusy(false) } }
  return <form className="modal-form" onSubmit={(event) => void submit(event)}><label htmlFor="member-name">Their name</label><input id="member-name" autoFocus required maxLength={70} placeholder="e.g. Sam" value={name} onChange={(event) => setName(event.target.value)} /><p className="field-note">They can claim this spot by joining with the same profile name.</p>{error && <p className="form-error">{error}</p>}<button className="primary-button full-button" disabled={busy}>{busy ? 'Adding…' : 'Add to group'} <ArrowRight size={16} /></button></form>
}
function distribute(total: number, weights: number[]) {
  const cents = Math.round(total * 100); const sum = weights.reduce((acc, value) => acc + value, 0); let used = 0
  if (sum <= 0) return weights.map(() => 0)
  return weights.map((weight, index) => { const part = index === weights.length - 1 ? cents - used : Math.floor(cents * weight / sum); used += part; return part / 100 })
}
function computeExpenseSplits(draft: ExpenseDraft) {
  const weights = draft.entries.map((entry) => entry.value)
  const amounts = draft.mode === 'exact' || draft.mode === 'itemized' ? weights.map((value) => Math.round(value * 100) / 100) : distribute(draft.amount, weights)
  return draft.entries.map((entry, index) => ({ member_id: entry.memberId, amount: amounts[index], shares: draft.mode === 'shares' ? entry.value : null })).filter((row) => row.amount > 0)
}
function ExpenseForm({ members, expense, payers, splits, items, onSubmit, busy, setBusy }: { members: GroupMember[]; expense: Expense | null; payers: ExpensePayer[]; splits: ExpenseSplit[]; items: ExpenseItem[]; onSubmit: (draft: ExpenseDraft) => Promise<void>; busy: boolean; setBusy: (value: boolean) => void }) {
  const [title, setTitle] = useState(expense?.title ?? '')
  const [date, setDate] = useState(expense?.expense_date ?? defaultExpenseDate)
  const [category, setCategory] = useState(expense?.category ?? 'Food')
  const [notes, setNotes] = useState(expense?.notes ?? '')
  const [mode, setMode] = useState<SplitMode>(expense?.split_mode ?? 'equal')
  const [amount, setAmount] = useState(expense?.total_amount ? String(expense.total_amount) : '')
  const [selected, setSelected] = useState<string[]>(splits.length ? splits.map((item) => item.member_id) : members.map((item) => item.id))
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(splits.map((item) => [item.member_id, mode === 'shares' ? String(item.shares ?? 1) : mode === 'percentages' && expense ? String(Number(item.amount) / Number(expense.total_amount) * 100) : String(item.amount)])))
  const [payerRows, setPayerRows] = useState<PayerDraft[]>(payers.length ? payers.map((item) => ({ memberId: item.member_id, amount: String(item.amount) })) : [{ memberId: members[0]?.id ?? '', amount: expense?.total_amount ? String(expense.total_amount) : '' }])
  const [lines, setLines] = useState<LineDraft[]>(items.length ? items.map((item) => ({ title: item.title, amount: String(item.amount), memberIds: item.member_ids })) : [{ title: '', amount: '', memberIds: members.map((item) => item.id) }])
  const [tax, setTax] = useState(String(expense?.tax_amount ?? 0))
  const [tip, setTip] = useState(String(expense?.tip_amount ?? 0))
  const [error, setError] = useState('')
  const regularTotal = Number(amount)
  const itemAmount = Number(tax || 0) + Number(tip || 0) + lines.reduce((sum, item) => sum + Number(item.amount || 0), 0)
  const total = mode === 'itemized' ? itemAmount : regularTotal
  const payerTotal = payerRows.reduce((sum, item) => sum + Number(item.amount || 0), 0)
  const splitValues = selected.map((id) => mode === 'equal' ? 1 : mode === 'shares' ? Number(values[id] ?? '1') : Number(values[id] || 0))
  const splitTotal = splitValues.reduce((sum, item) => sum + item, 0)
  const updateAmount = (value: string) => { setAmount(value); if (payerRows.length === 1) setPayerRows([{ ...payerRows[0], amount: value }]) }
  const submit = async (event: FormEvent) => {
    event.preventDefault(); const payEntries = payerRows.filter((item) => item.memberId && Number(item.amount) > 0)
    if (!members.length) return setError('Add at least one group member first.')
    if (!(total > 0)) return setError('Enter an amount greater than zero.')
    if (!payEntries.length || Math.abs(payerTotal - total) > 0.01) return setError(`Payer amounts must add up to ${formatINR(total)}.`)
    if (mode === 'equal' && !selected.length) return setError('Choose at least one person to split with.')
    if (mode === 'exact' && Math.abs(splitTotal - total) > 0.01) return setError(`Exact shares must add up to ${formatINR(total)}.`)
    if (mode === 'percentages' && Math.abs(splitTotal - 100) > 0.01) return setError('Percentages must add up to 100%.')
    if (mode === 'shares' && splitTotal <= 0) return setError('Shares need to add up to more than zero.')
    if (mode === 'itemized' && lines.some((line) => !line.title.trim() || Number(line.amount) <= 0 || !line.memberIds.length)) return setError('Each bill item needs a title, amount, and at least one person.')
    let entries: { memberId: string; value: number }[]
    if (mode === 'itemized') {
      const perMember = new Map<string, number>()
      for (const line of lines) for (const [index, memberId] of line.memberIds.entries()) {
        const part = distribute(Number(line.amount), line.memberIds.map(() => 1))[index] ?? 0
        perMember.set(memberId, (perMember.get(memberId) ?? 0) + part)
      }
      const adjustment = distribute(Number(tax || 0) + Number(tip || 0), [...perMember.values()])
      entries = [...perMember.keys()].map((memberId, index) => ({ memberId, value: (perMember.get(memberId) ?? 0) + (adjustment[index] ?? 0) }))
    } else entries = selected.map((memberId) => ({ memberId, value: mode === 'equal' ? 1 : mode === 'shares' ? Number(values[memberId] ?? '1') : Number(values[memberId] || 0) }))
    setBusy(true); setError('')
    try { await onSubmit({ title, date, category, notes, mode, amount: total, tax: Number(tax), tip: Number(tip), items: mode === 'itemized' ? lines : [], entries, payers: payEntries.map((item) => ({ memberId: item.memberId, amount: Number(item.amount) })) }) }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save this expense.') }
    finally { setBusy(false) }
  }
  const toggle = (id: string) => setSelected((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id])
  const splitValid = mode === 'percentages' ? Math.abs(splitTotal - 100) < 0.01 : mode === 'exact' ? Math.abs(splitTotal - total) < 0.01 : mode === 'shares' ? splitTotal > 0 : false
  return <form className="expense-form" onSubmit={(event) => void submit(event)}><div className="expense-form-columns"><div className="expense-primary-fields"><label htmlFor="expense-title">What was it?</label><input id="expense-title" autoFocus required maxLength={100} placeholder="e.g. Dinner at the beach" value={title} onChange={(event) => setTitle(event.target.value)} /><div className="field-pair"><div><label htmlFor="expense-date">Date</label><input id="expense-date" type="date" required value={date} onChange={(event) => setDate(event.target.value)} /></div><div><label htmlFor="expense-category">Category</label><select id="expense-category" value={category} onChange={(event) => setCategory(event.target.value)}>{categories.map((item) => <option key={item}>{item}</option>)}</select></div></div>{mode !== 'itemized' ? <div><label htmlFor="expense-amount">Total amount <span>INR · ₹</span></label><input id="expense-amount" type="number" min="0.01" step="0.01" required placeholder="0.00" value={amount} onChange={(event) => updateAmount(event.target.value)} /></div> : <div className="item-total-preview"><span>Bill total</span><strong>{formatINR(total)}</strong></div>}<label htmlFor="expense-notes">Note <span>OPTIONAL</span></label><textarea id="expense-notes" rows={2} maxLength={500} placeholder="A little context for the group" value={notes} onChange={(event) => setNotes(event.target.value)} /></div><div className="expense-split-fields"><label>Paid by <span>AMOUNTS MUST MATCH TOTAL</span></label>{payerRows.map((row, index) => <div className="payer-row" key={index}><select required aria-label={`Payer ${index + 1}`} value={row.memberId} onChange={(event) => setPayerRows((current) => current.map((item, rowIndex) => rowIndex === index ? { ...item, memberId: event.target.value } : item))}>{members.map((member) => <option key={member.id} value={member.id}>{member.display_name}</option>)}</select><input aria-label="Amount paid" type="number" min="0" step="0.01" placeholder="0.00" value={row.amount} onChange={(event) => setPayerRows((current) => current.map((item, rowIndex) => rowIndex === index ? { ...item, amount: event.target.value } : item))} />{payerRows.length > 1 && <button type="button" className="icon-button" aria-label="Remove payer" onClick={() => setPayerRows((current) => current.filter((_, rowIndex) => rowIndex !== index))}><X size={15} /></button>}</div>)}<div className="payer-actions"><button type="button" className="text-action" onClick={() => setPayerRows((current) => [...current, { memberId: members[0]?.id ?? '', amount: '' }])}><Plus size={13} /> Add another payer</button><span className={Math.abs(payerTotal - total) <= 0.01 && total > 0 ? 'sum-valid' : 'sum-pending'}>{formatINR(payerTotal)} / {formatINR(total)}</span></div><label>Split type</label><div className="split-tabs">{(['equal', 'exact', 'percentages', 'shares', 'itemized'] as SplitMode[]).map((item) => <button type="button" key={item} className={mode === item ? 'selected' : ''} onClick={() => setMode(item)}>{item === 'percentages' ? '%' : item === 'itemized' ? 'Items' : item === 'equal' ? 'Equal' : item === 'exact' ? 'Exact' : 'Shares'}</button>)}</div>{mode === 'itemized' ? <div className="itemized-fields"><div className="line-items-heading"><span>ITEM</span><span>AMOUNT</span></div>{lines.map((line, index) => <div className="item-line" key={index}><input aria-label="Item name" placeholder="Item name" value={line.title} onChange={(event) => setLines((current) => current.map((item, rowIndex) => rowIndex === index ? { ...item, title: event.target.value } : item))} /><input aria-label="Item amount" type="number" min="0" step="0.01" placeholder="0.00" value={line.amount} onChange={(event) => setLines((current) => current.map((item, rowIndex) => rowIndex === index ? { ...item, amount: event.target.value } : item))} />{lines.length > 1 && <button type="button" className="icon-button" aria-label="Remove item" onClick={() => setLines((current) => current.filter((_, rowIndex) => rowIndex !== index))}><X size={14} /></button>}<div className="item-assignees">{members.map((member) => <label key={member.id}><input type="checkbox" checked={line.memberIds.includes(member.id)} onChange={() => setLines((current) => current.map((item, rowIndex) => rowIndex === index ? { ...item, memberIds: item.memberIds.includes(member.id) ? item.memberIds.filter((id) => id !== member.id) : [...item.memberIds, member.id] } : item))} />{member.display_name}</label>)}</div></div>)}<button type="button" className="text-action" onClick={() => setLines((current) => [...current, { title: '', amount: '', memberIds: members.map((item) => item.id) }])}><Plus size={13} /> Add bill item</button><div className="field-pair adjustment-fields"><div><label htmlFor="expense-tax">Tax</label><input id="expense-tax" type="number" min="0" step="0.01" value={tax} onChange={(event) => setTax(event.target.value)} /></div><div><label htmlFor="expense-tip">Tip</label><input id="expense-tip" type="number" min="0" step="0.01" value={tip} onChange={(event) => setTip(event.target.value)} /></div></div><p className="field-note">Tax and tip are shared proportionally to item subtotals.</p></div> : <div className="split-people-list">{members.map((member) => <div className="split-person" key={member.id}><label><input type="checkbox" checked={selected.includes(member.id)} onChange={() => toggle(member.id)} /><span className="avatar tiny-avatar">{member.display_name.slice(0, 1).toUpperCase()}</span><span>{member.display_name}</span></label>{mode !== 'equal' && selected.includes(member.id) && <div className="split-input-wrap"><input type="number" min="0" step={mode === 'percentages' || mode === 'shares' ? '0.1' : '0.01'} placeholder={mode === 'percentages' ? '%' : mode === 'shares' ? '1' : '0.00'} value={values[member.id] ?? (mode === 'shares' ? '1' : '')} onChange={(event) => setValues((current) => ({ ...current, [member.id]: event.target.value }))} /><span>{mode === 'percentages' ? '%' : mode === 'shares' ? 'x' : '₹'}</span></div>}</div>)}</div>}{mode !== 'equal' && mode !== 'itemized' && <p className={`split-total-note ${splitValid ? 'valid' : ''}`}>{mode === 'percentages' ? `${splitTotal.toFixed(1)}% of 100%` : mode === 'shares' ? `${splitTotal} shares` : `${formatINR(splitTotal)} of ${formatINR(total)}`}</p>}</div></div>{error && <p className="form-error">{error}</p>}<div className="modal-form-footer"><span><ShieldCheck size={14} /> Every share is checked before saving.</span><button className="primary-button" disabled={busy || !members.length}>{busy ? 'Saving…' : expense ? 'Save changes' : 'Save expense'} <ArrowRight size={15} /></button></div></form>
}
function SettleForm({ target, onSubmit, busy, setBusy }: { target: { from: Balance; to: Balance; amount: number }; onSubmit: (amount: number, from: string, to: string) => Promise<void>; busy: boolean; setBusy: (value: boolean) => void }) {
  const [amount, setAmount] = useState(target.amount.toFixed(2))
  const [error, setError] = useState('')
  const upiId = target.to.member.upi_id
  const paymentUrl = upiId ? `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(target.to.member.display_name)}&am=${encodeURIComponent(amount)}&cu=INR` : null
  const submit = async (event: FormEvent) => { event.preventDefault(); const value = Number(amount); if (!(value > 0) || value > target.amount + 0.01) return setError(`Enter an amount up to ${formatINR(target.amount)}.`); setBusy(true); setError(''); try { await onSubmit(value, target.from.member.id, target.to.member.id) } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not record this settlement.') } finally { setBusy(false) } }
  return <form className="modal-form settle-form" onSubmit={(event) => void submit(event)}><div className="settle-direction"><span className="avatar">{target.from.member.display_name.slice(0, 1).toUpperCase()}</span><span><strong>{target.from.member.display_name}</strong><small>pays</small></span><ArrowRight size={17} /><span className="avatar">{target.to.member.display_name.slice(0, 1).toUpperCase()}</span><span><strong>{target.to.member.display_name}</strong><small>receives</small></span></div><label htmlFor="settle-amount">Amount <span>INR · ₹</span></label><input id="settle-amount" type="number" autoFocus min="0.01" max={target.amount} step="0.01" required value={amount} onChange={(event) => setAmount(event.target.value)} /><p className="field-note">Suggested payment: {formatINR(target.amount)}. Partial settlements are fine.</p>{error && <p className="form-error">{error}</p>}{paymentUrl ? <a className="upi-button" href={paymentUrl}><ArrowDownLeft size={16} /> Pay via UPI <span>{upiId}</span><ArrowRight size={14} /></a> : <p className="field-note upi-missing">No UPI ID saved for {target.to.member.display_name}.</p>}<button className="primary-button full-button" disabled={busy}>{busy ? 'Recording…' : 'Mark as paid'} <Check size={16} /></button></form>
}
function ExpenseRow({ expense, payers, members }: { expense: Expense; payers: ExpensePayer[]; members: GroupMember[] }) {
  const payerNames = payers.map((payer) => members.find((member) => member.id === payer.member_id)?.display_name).filter(Boolean).join(', ')
  const date = new Date(`${expense.expense_date}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
  return <div className="expense-row"><span className={`expense-symbol cat-${expense.category.toLowerCase()}`}>{categoryIndex[expense.category] ?? '•'}</span><div className="expense-info"><strong>{expense.title}</strong><span>{date} <i /> {expense.category}{payerNames ? ` · paid by ${payerNames}` : ''}</span></div><strong className="expense-amount">{formatINR(Number(expense.total_amount))}</strong></div>
}
function ExpenseList({ expenses, members, payers, onAdd, onEdit, onDelete }: { expenses: Expense[]; members: GroupMember[]; payers: ExpensePayer[]; onAdd: () => void; onEdit: (expense: Expense) => void; onDelete: (expense: Expense) => void }) {
  return <section className="section-panel full-panel"><div className="panel-heading"><div><span className="eyebrow">THE LEDGER</span><h2>{expenses.length} {expenses.length === 1 ? 'expense' : 'expenses'}</h2></div><button className="primary-button compact-button" onClick={onAdd}><Plus size={15} /> Add expense</button></div>{expenses.length ? <div className="expense-list">{expenses.map((expense) => <div className="expense-list-entry" key={expense.id}><ExpenseRow expense={expense} payers={payers.filter((payer) => payer.expense_id === expense.id)} members={members} /><div className="row-actions"><button className="icon-button" aria-label={`Edit ${expense.title}`} onClick={() => onEdit(expense)}><Receipt size={15} /></button><button className="icon-button danger-hover" aria-label={`Delete ${expense.title}`} onClick={() => onDelete(expense)}><X size={15} /></button></div></div>)}</div> : <EmptyState title="The ledger’s still fresh." detail="Add the first expense and split it with the group." action="Add expense" onAction={onAdd} />}</section>
}
function Overview({ total, expenses, balances, debts, categories: categoryTotals, members, splits, onAdd, onAll, onBalances }: { total: number; expenses: Expense[]; balances: Balance[]; debts: ReturnType<typeof simplifyDebts>; categories: { name: string; total: number }[]; members: GroupMember[]; splits: ExpenseSplit[]; onAdd: () => void; onAll: () => void; onBalances: () => void }) {
  const top = categoryTotals[0]
  return <><section className="overview-metrics"><div className="metric-main"><div className="metric-kicker"><span>GROUP SPEND</span><span className="metric-period"><span className="pulse-dot" /> ALL TIME</span></div><strong className="metric-number">{formatINR(total)}</strong><div className="metric-bottom"><span>{expenses.length} {expenses.length === 1 ? 'expense' : 'expenses'} logged</span><span className="metric-icon"><BarChart3 size={20} /></span></div></div><div className="metric-side"><div className="metric-kicker"><span>TO SETTLE</span><span className="metric-icon-small"><ArrowDownLeft size={17} /></span></div><strong>{debts.length}</strong><p>{debts.length === 1 ? 'suggested transfer' : 'suggested transfers'} to square up</p><button className="text-action" onClick={onBalances}>See balances <ArrowRight size={14} /></button></div><div className="metric-side metric-category"><div className="metric-kicker"><span>TOP CATEGORY</span><span className="category-number">{top ? categoryIndex[top.name] : '—'}</span></div><strong>{top?.name ?? 'Nothing yet'}</strong><p>{top ? `${formatINR(top.total)} of group spend` : 'Add an expense to get started'}</p><span className="category-rule" /></div></section><section className="overview-columns"><div className="section-panel recent-panel"><div className="panel-heading"><div><span className="eyebrow">JUST HAPPENED</span><h2>Latest expenses</h2></div><button className="link-button" onClick={onAll}>View all <ArrowRight size={14} /></button></div>{expenses.length ? <div className="recent-list">{expenses.slice(0, 4).map((expense) => <ExpenseRow key={expense.id} expense={expense} payers={[]} members={members} />)}</div> : <div className="empty-inline"><span className="empty-receipt"><Receipt size={19} /></span><div><strong>No expenses in the ledger.</strong><p>Start with the last thing your group split.</p></div><button className="text-action" onClick={onAdd}>Add one <ArrowRight size={14} /></button></div>}</div><div className="section-panel balance-panel"><div className="panel-heading"><div><span className="eyebrow">THE SHORT VERSION</span><h2>Balances</h2></div><button className="icon-button" title="View balances" onClick={onBalances}><ArrowRight size={16} /></button></div><div className="balance-mini-list">{balances.slice(0, 4).map((balance) => <div className="balance-mini-row" key={balance.member.id}><span className="avatar small-avatar">{balance.member.display_name.slice(0, 1).toUpperCase()}</span><span className="mini-member-name">{balance.member.display_name}</span><strong className={balance.net > 0.005 ? 'positive' : balance.net < -0.005 ? 'negative' : ''}>{balance.net > 0.005 ? '+' : ''}{formatINR(balance.net)}</strong></div>)}{!balances.length && <p className="muted">Add your friends to start a shared tab.</p>}</div><button className="balance-detail-link" onClick={onBalances}>Open balance sheet <ArrowRight size={14} /></button></div></section><div className="overview-footnote"><span><Sparkles size={14} /> {splits.length ? 'Everyone’s share, all in one place.' : 'Clean maths. Clear heads. Better plans.'}</span><span>INR · {members.length} {members.length === 1 ? 'person' : 'people'}</span></div></>
}
function Analytics({ categories: categoryTotals, memberSpend, total }: { categories: { name: string; total: number }[]; memberSpend: { member: GroupMember; total: number }[]; total: number }) {
  const colors = ['#e17c59', '#6f9c89', '#e3b951', '#748ca8', '#c17d83', '#789b55']
  return <section className="analytics-section"><div className="analytics-intro"><span className="eyebrow">A LITTLE PERSPECTIVE</span><h2>Where it went.</h2><p>The shape of the group’s spending so far.</p></div><div className="analytics-grid"><div className="section-panel category-chart"><div className="panel-heading"><div><span className="eyebrow">SPEND BY CATEGORY</span><h2>Category mix</h2></div><span className="chart-total">{formatINR(total)}</span></div>{categoryTotals.length ? <><div className="stacked-bar">{categoryTotals.map((item, index) => <span key={item.name} style={{ width: `${total ? item.total / total * 100 : 0}%`, background: colors[index % colors.length] }} title={`${item.name}: ${formatINR(item.total)}`} />)}</div><div className="category-legend">{categoryTotals.map((item, index) => <div key={item.name}><span className="legend-dot" style={{ background: colors[index % colors.length] }} /><span>{item.name}</span><strong>{formatINR(item.total)}</strong></div>)}</div></> : <div className="chart-empty"><BarChart3 size={21} /><span>No categories yet. Add an expense to see the mix.</span></div>}</div><div className="section-panel person-chart"><div className="panel-heading"><div><span className="eyebrow">SHARE BY PERSON</span><h2>Everyone’s share</h2></div></div>{memberSpend.length ? <div className="person-bars">{memberSpend.slice(0, 6).map((item, index) => <div className="person-bar-row" key={item.member.id}><div><span>{item.member.display_name}</span><strong>{formatINR(item.total)}</strong></div><span className="bar-track"><i style={{ width: `${Math.max(3, item.total / (memberSpend[0]?.total || 1) * 100)}%`, background: colors[index % colors.length] }} /></span></div>)}</div> : <div className="chart-empty"><Wallet size={21} /><span>Shares appear after the first expense.</span></div>}</div></div></section>
}
function BalancesView({ balances, debts, simplified, setSimplified, onSettle }: { balances: Balance[]; debts: ReturnType<typeof simplifyDebts>; simplified: boolean; setSimplified: (value: boolean) => void; onSettle: (from: Balance, to: Balance, amount: number) => void }) {
  return <div className="balances-layout"><section className="section-panel balance-sheet"><div className="panel-heading"><div><span className="eyebrow">EVERYONE’S POSITION</span><h2>Group balances</h2></div><div className="segmented"><button className={simplified ? 'selected' : ''} onClick={() => setSimplified(true)}>Simplified</button><button className={!simplified ? 'selected' : ''} onClick={() => setSimplified(false)}>Detailed</button></div></div><div className="balance-table-head"><span>MEMBER</span><span>PAID</span><span>SHARE</span><span>NET POSITION</span></div>{balances.map((balance) => <div className="balance-table-row" key={balance.member.id}><span className="table-member"><span className="avatar small-avatar">{balance.member.display_name.slice(0, 1).toUpperCase()}</span><strong>{balance.member.display_name}</strong></span><span>{formatINR(balance.paid)}</span><span>{formatINR(balance.share)}</span><strong className={balance.net > 0.005 ? 'positive' : balance.net < -0.005 ? 'negative' : 'neutral'}>{balance.net > 0.005 ? '+' : ''}{formatINR(balance.net)}<small>{balance.net > 0.005 ? ' gets back' : balance.net < -0.005 ? ' owes' : ' settled'}</small></strong></div>)}{!balances.length && <p className="muted panel-empty">Add a person or expense to calculate group balances.</p>}</section><section className="section-panel settle-panel"><div className="panel-heading"><div><span className="eyebrow">FEWER TRANSFERS</span><h2>Suggested settles</h2></div><span className="settle-count">{debts.length}</span></div>{simplified ? <div className="suggestion-list">{debts.map((debt, index) => <div className="suggestion" key={`${debt.from.member.id}-${debt.to.member.id}`}><span className="suggestion-index">0{index + 1}</span><div className="suggestion-copy"><span><strong>{debt.from.member.display_name}</strong> pays <strong>{debt.to.member.display_name}</strong></span><strong>{formatINR(debt.amount)}</strong></div><button className="settle-action" title="Settle up" onClick={() => onSettle(debt.from, debt.to, debt.amount)}><ArrowRight size={16} /></button></div>)}{!debts.length && <div className="settled-empty"><span><Check size={18} /></span><strong>All square.</strong><p>No transfers are needed right now.</p></div>}</div> : <div className="detailed-note"><BarChart3 size={17} /><p>Detailed mode shows each person’s net position above. Simplified mode turns the same total into the fewest practical transfers.</p></div>}<div className="settle-foot"><ShieldCheck size={14} /> Suggested amounts update as soon as a settlement is recorded.</div></section></div>
}
function ActivityView({ events, expenses }: { events: ActivityEvent[]; expenses: Expense[] }) {
  return <section className="section-panel full-panel activity-panel"><div className="panel-heading"><div><span className="eyebrow">CHRONOLOGICAL</span><h2>Group activity</h2></div><Activity size={18} className="muted" /></div>{events.length ? <div className="timeline">{events.map((event) => { const related = expenses.find((item) => item.id === event.expense_id); return <div className="timeline-event" key={event.id}><span className={`timeline-icon ${event.event_type.startsWith('settlement') ? 'settlement' : ''}`}>{event.event_type.startsWith('settlement') ? <ArrowRight size={15} /> : <Receipt size={15} />}</span><div><strong>{event.actor_name}</strong><p>{event.summary}{related && <span className="timeline-category"> · {related.category}</span>}</p><small>{new Date(event.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</small></div></div>})}</div> : <EmptyState title="Quiet so far." detail="Once the group starts splitting, the story will show up here." />}</section>
}
function EmptyState({ title, detail, action, onAction }: { title: string; detail: string; action?: string; onAction?: () => void }) {
  return <div className="empty-state"><span className="empty-state-icon"><Receipt size={20} /></span><strong>{title}</strong><p>{detail}</p>{action && onAction && <button className="text-action" onClick={onAction}>{action} <ArrowRight size={14} /></button>}</div>
}

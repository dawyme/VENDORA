import { formatMoney } from '@/lib/commerce/format';
import { deleteExpenseAction, saveExpenseAction, setExpenseStatusAction } from '../business-actions';
import { formatDate } from '../WorkspacePrimitives';

export type Expense = { id: string; category: string; description: string; amount_minor: number; currency: string; expense_date: string; status: 'pending' | 'approved' | 'rejected'; receipt_url: string | null; notes: string; updated_at: string };

function ExpenseForm({ expense }: { expense?: Expense }) {
  return <form action={saveExpenseAction} className="phase4-form-grid workspace-form-grid">
    {expense && <input type="hidden" name="expense_id" value={expense.id} />}
    <label>Category<select name="category" defaultValue={expense?.category ?? 'software'}><option value="software">Software</option><option value="shipping">Shipping</option><option value="marketing">Marketing</option><option value="contractor">Contractor</option><option value="inventory">Inventory</option><option value="other">Other</option></select></label>
    <label>Description<input name="description" required maxLength={200} defaultValue={expense?.description ?? ''} placeholder="Design subscription" /></label>
    <label>Amount<input name="amount" inputMode="decimal" required defaultValue={expense ? (expense.amount_minor / 100).toFixed(2) : ''} placeholder="49.00" /></label><label>Currency<input name="currency" required maxLength={3} defaultValue={expense?.currency ?? 'USD'} /></label>
    <label>Expense date<input name="expense_date" type="date" required defaultValue={expense?.expense_date ?? new Date().toISOString().slice(0, 10)} /></label><label>Receipt URL (HTTPS)<input name="receipt_url" type="url" maxLength={2048} defaultValue={expense?.receipt_url ?? ''} placeholder="https://example.com/receipt.pdf" /></label>
    <label className="phase4-wide">Notes<textarea name="notes" rows={2} maxLength={1000} defaultValue={expense?.notes ?? ''} /></label>
    <button className="button-primary" type="submit">{expense ? 'Save expense' : 'Record expense'} <span>↗</span></button>
  </form>;
}

export function ExpenseManager({ expenses, canManage }: { expenses: Expense[]; canManage: boolean }) {
  if (!canManage) return <section className="surface-card commerce-panel"><div className="surface-heading"><div><span className="eyebrow-label">MERCHANT EXPENSES</span><h2>Expense records</h2></div><span className="quiet-badge">OWNER / ADMIN ONLY</span></div><p className="permission-note">Your staff role cannot view merchant-entered expense records.</p></section>;
  return <section className="surface-card commerce-panel" style={{ marginTop: 16 }}><div className="surface-heading"><div><span className="eyebrow-label">MERCHANT-ENTERED EXPENSES</span><h2>Costs, separate from revenue</h2></div><span className="quiet-badge">NOT PROVIDER PAYOUTS</span></div>
    <details className="phase4-details workspace-add-link" open={expenses.length === 0}><summary>Record an expense</summary><ExpenseForm /></details>
    {expenses.length === 0 ? <p className="phase4-empty">No expenses recorded. Add only real business costs; this does not create a payment or payout transaction.</p> : <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>DATE</th><th>EXPENSE</th><th>AMOUNT</th><th>STATUS</th><th>ACTIONS</th></tr></thead><tbody>{expenses.map((expense) => <tr key={expense.id}><td>{formatDate(expense.expense_date)}</td><td><strong>{expense.description}</strong><small>{expense.category}{expense.notes ? ` · ${expense.notes}` : ''}</small></td><td>{formatMoney(expense.amount_minor, expense.currency)}</td><td><span className={`phase4-tag ${expense.status === 'approved' ? 'succeeded' : expense.status === 'rejected' ? 'failed' : 'pending'}`}>{expense.status}</span></td><td><div className="phase4-inline-form">{expense.status === 'pending' ? <><form action={setExpenseStatusAction}><input type="hidden" name="expense_id" value={expense.id} /><input type="hidden" name="status" value="approved" /><button className="button-secondary" type="submit">Approve</button></form><form action={setExpenseStatusAction}><input type="hidden" name="expense_id" value={expense.id} /><input type="hidden" name="status" value="rejected" /><button className="button-outline-danger" type="submit">Reject</button></form></> : <form action={setExpenseStatusAction}><input type="hidden" name="expense_id" value={expense.id} /><input type="hidden" name="status" value="pending" /><button className="button-secondary" type="submit">Reopen</button></form>}{expense.status === 'pending' && <><details className="phase4-details"><summary>Edit</summary><ExpenseForm expense={expense} /></details><form action={deleteExpenseAction}><input type="hidden" name="expense_id" value={expense.id} /><button className="button-outline-danger" type="submit">Delete</button></form></>}</div></td></tr>)}</tbody></table></div>}
  </section>;
}

import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ExpenseDocumentPanel } from '@/components/expenses/ExpenseDocumentPanel';
import { ExpenseForm } from '@/components/expenses/ExpenseForm';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useExpenses } from '@/hooks/useExpenses';
import { toast } from '@/hooks/use-toast';
import { ExpenseDocument, ExpenseInput } from '@/types/finance';
import { AlertTriangle, ArrowLeft, Trash2 } from 'lucide-react';

export function EditExpense() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [voidReason, setVoidReason] = useState('');
  const [remember, setRemember] = useState(false);
  const expenses = useExpenses((state) => state.expenses);
  const loading = useExpenses((state) => state.loading);
  const busy = useExpenses((state) => state.busy);
  const error = useExpenses((state) => state.error);
  const orphanCleanups = useExpenses((state) => state.orphanCleanups);
  const loadExpenses = useExpenses((state) => state.loadExpenses);
  const updateExpense = useExpenses((state) => state.updateExpense);
  const deleteDraftExpense = useExpenses((state) => state.deleteDraftExpense);
  const voidExpense = useExpenses((state) => state.voidExpense);
  const uploadDocument = useExpenses((state) => state.uploadDocument);
  const removeDocument = useExpenses((state) => state.removeDocument);
  const replaceDocument = useExpenses((state) => state.replaceDocument);
  const retryOrphanCleanup = useExpenses((state) => state.retryOrphanCleanup);
  const setPrimary = useExpenses(state => state.setPrimary);
  const splitDocument = useExpenses(state => state.splitDocument);
  const rememberVendor = useExpenses(state => state.rememberVendor);
  const expense = expenses.find((candidate) => candidate.id === id);
  const orphanCleanup = orphanCleanups.find((cleanup) => cleanup.expenseId === id);

  useEffect(() => { void loadExpenses().catch(() => undefined); }, [loadExpenses]);

  const save = async (input: ExpenseInput, receipt?: File) => {
    if (!id) return;
    try {
      await updateExpense(id, input, receipt);
      if (remember && input.status === 'booked' && expense?.source === 'gmail' && expense.status === 'needs_review') {
        await rememberVendor(id, 'always_include');
      }
      toast({
        title:
          expense?.status === 'booked'
            ? 'Expense updated'
            : input.status === 'booked'
              ? 'Expense booked'
              : 'Saved for review',
      });
      navigate('/expenses');
    } catch (saveError) {
      toast({ title: 'Could not save expense', description: saveError instanceof Error ? saveError.message : 'Please try again.', variant: 'destructive' });
    }
  };

  const deleteExpense = async () => {
    if (!id || !window.confirm('Delete this review expense and its attached files?')) return;
    try {
      await deleteDraftExpense(id);
      toast({ title: 'Review expense deleted' });
      navigate('/expenses');
    } catch (deleteError) {
      toast({ title: 'Could not delete expense', description: deleteError instanceof Error ? deleteError.message : 'Please retry.', variant: 'destructive' });
    }
  };

  const ignore = async () => {
    if (!id) return;
    try { if (remember) await rememberVendor(id, 'ignore'); await deleteDraftExpense(id); navigate('/expenses?status=needs_review'); }
    catch { toast({ title: 'Could not ignore this candidate', description: 'Please retry.', variant: 'destructive' }); }
  };

  const voidRecord = async () => {
    if (!id) return;
    try {
      await voidExpense(id, voidReason);
      toast({ title: 'Expense voided' });
      navigate('/expenses');
    } catch (voidError) {
      toast({ title: 'Could not void expense', description: voidError instanceof Error ? voidError.message : 'Enter a reason and retry.', variant: 'destructive' });
    }
  };

  if (loading && !expense) return <p className="py-12 text-sm text-muted-foreground">Loading expense…</p>;
  if (!expense) return (
    <div className="space-y-4"><Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Expense not found</AlertTitle><AlertDescription>{error ?? 'It may have been deleted or is not available to this account.'}</AlertDescription></Alert><Button asChild variant="outline"><Link to="/expenses"><ArrowLeft /> Back to expenses</Link></Button></div>
  );

  const remove = async (document: ExpenseDocument) => { await removeDocument(expense.id, document); };
  const replace = async (document: ExpenseDocument, file: File) => { await replaceDocument(expense.id, document, file); };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <Button asChild variant="ghost" size="sm"><Link to="/expenses"><ArrowLeft /> Back to expenses</Link></Button>
      {expense.source === 'gmail' && expense.status === 'needs_review' && <section className="flex flex-wrap items-center gap-4 rounded-lg border p-4">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />Remember for this vendor</label>
        <p className="text-sm text-muted-foreground">Booking will include future documents for review. Ignoring will skip this sender domain.</p>
        <Button variant="outline" onClick={() => void ignore()} disabled={busy}>Ignore candidate</Button>
      </section>}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(24rem,.85fr)] xl:grid-cols-[minmax(0,1.2fr)_minmax(26rem,.8fr)]">
        <ExpenseForm expense={expense} initialStatus={expense.status} onSave={save} busy={busy} />
        <ExpenseDocumentPanel
          expense={expense}
          busy={busy}
          onUpload={(file) => uploadDocument(expense.id, file).then(() => undefined)}
          onRemove={remove}
          onReplace={replace}
          onPrimary={setPrimary}
          onSplit={splitDocument}
          orphanCleanup={orphanCleanup}
          onRetryCleanup={retryOrphanCleanup}
        />
      </div>
      {expense.status !== 'voided' && (
        <section className="rounded-lg border border-destructive/30 p-5">
          <h2 className="font-semibold">Void this expense</h2>
          <p className="mt-1 text-sm text-muted-foreground">Keep the record and explain why it should be excluded from tax records.</p>
          <div className="mt-4 flex flex-wrap gap-3"><div className="min-w-56 flex-1"><Label htmlFor="voidReason">Reason</Label><Input id="voidReason" value={voidReason} onChange={(event) => setVoidReason(event.target.value)} /></div><Button className="self-end" variant="destructive" onClick={() => void voidRecord()} disabled={busy}>Void expense</Button></div>
        </section>
      )}
      {expense.status === 'needs_review' && <Button variant="ghost" className="text-destructive hover:text-destructive" onClick={() => void deleteExpense()} disabled={busy}><Trash2 /> Delete review draft</Button>}
    </div>
  );
}

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Expense } from '@/types/finance';
import { ExpenseForm } from './ExpenseForm';

afterEach(cleanup);

const bookedGmailExpense: Expense = {
  id: 'expense-1',
  vendor: 'Figma',
  vendorInvoiceNumber: 'FIG-100',
  category: 'software',
  description: 'Monthly plan',
  expenseDate: '2026-01-05',
  paidDate: '2026-01-06',
  netAmount: 10,
  vatAmount: 1.9,
  grossAmount: 11.9,
  currency: 'EUR',
  status: 'booked',
  source: 'gmail',
  notes: '',
  createdAt: '2026-01-05T00:00:00Z',
  updatedAt: '2026-01-05T00:00:00Z',
  documents: [{
    id: 'doc-1', expenseId: 'expense-1', documentRole: 'invoice', isPrimary: true,
    storagePath: 'u/expense-1/a.pdf', filename: 'invoice.pdf', detectedMimeType: 'application/pdf',
    byteSize: 100, sha256: 'a'.repeat(64), createdAt: '2026-01-05T00:00:00Z', updatedAt: '2026-01-05T00:00:00Z',
  }],
};

describe('ExpenseForm', () => {
  it('keeps a new uploaded receipt in review until the user books it', async () => {
    const onSave = vi.fn();

    render(<ExpenseForm initialStatus="needs_review" onSave={onSave} />);
    await userEvent.type(screen.getByLabelText(/vendor/i), 'Figma');
    await userEvent.click(screen.getByRole('button', { name: /save for review/i }));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ vendor: 'Figma', status: 'needs_review' })
    );
  });

  it('allows editing fields on a booked expense with a warning banner while keeping receipts locked', async () => {
    const onSave = vi.fn();

    render(<ExpenseForm expense={bookedGmailExpense} initialStatus="booked" onSave={onSave} />);
    expect(screen.getByText(/editing a booked expense/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save for review/i })).not.toBeInTheDocument();

    const vendorInput = screen.getByLabelText(/vendor/i);
    await userEvent.clear(vendorInput);
    await userEvent.type(vendorInput, 'Figma Inc');
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ vendor: 'Figma Inc', status: 'booked' })
    );
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('gmailReviewConfirmed');
  });

  it('keeps voided expenses read-only', () => {
    render(<ExpenseForm expense={{ ...bookedGmailExpense, status: 'voided' }} initialStatus="voided" onSave={vi.fn()} />);
    expect(screen.getByText(/this expense is read-only/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save changes/i })).not.toBeInTheDocument();
  });
});

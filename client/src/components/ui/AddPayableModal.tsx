import React, { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, Receipt } from 'lucide-react';
import Modal from './Modal';
import { stockPurchasesApi, vendorsApi } from '../../services/inventory.service';
import { useAccountStore } from '../../store/accountStore';
import { formatCurrency, paiseToRupees, rupeesToPaise } from '../../lib/utils';
import toast from 'react-hot-toast';
import type { Vendor, VendorPayable } from '../../types';

const PAYABLE_CATEGORIES = [
  'Packaging & Boxes',
  'Labels & Stickers',
  'Bottles, Caps & Pumps',
  'Fragrance Oil / Raw Material',
  'Transport & Courier',
  'Opening Balance Payable',
  'Printing & Marketing Material',
  'Other Vendor Payable',
];

interface AddPayableModalProps {
  isOpen: boolean;
  onClose: () => void;
  editingPayable?: VendorPayable | null;
  initialVendorId?: string;
}

export const AddPayableModal: React.FC<AddPayableModalProps> = ({
  isOpen,
  onClose,
  editingPayable,
  initialVendorId,
}) => {
  const qc = useQueryClient();
  const { activeAccountId, accounts } = useAccountStore();

  const { data: vendorsData } = useQuery({ queryKey: ['vendors'], queryFn: () => vendorsApi.list() });
  const vendors: Vendor[] = vendorsData?.data?.data || [];

  const [accountId, setAccountId] = useState<string>('');
  const [vendor, setVendor] = useState<string>('');
  const [payableDate, setPayableDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [dueDate, setDueDate] = useState<string>('');
  const [billNumber, setBillNumber] = useState<string>('');
  const [category, setCategory] = useState<string>(PAYABLE_CATEGORIES[0]);
  const [description, setDescription] = useState<string>('');
  const [amountRupees, setAmountRupees] = useState<number>(0);
  const [paymentStatus, setPaymentStatus] = useState<'unpaid' | 'paid'>('unpaid');
  const [notes, setNotes] = useState<string>('');

  useEffect(() => {
    if (!isOpen) return;
    if (editingPayable) {
      const rawAcc = editingPayable.businessAccount;
      setAccountId(typeof rawAcc === 'object' && rawAcc ? rawAcc._id : String(rawAcc || ''));
      const rawVend = editingPayable.vendor;
      setVendor(typeof rawVend === 'object' && rawVend ? rawVend._id : String(rawVend || ''));
      setPayableDate(editingPayable.payableDate ? editingPayable.payableDate.split('T')[0] : new Date().toISOString().split('T')[0]);
      setDueDate(editingPayable.dueDate ? editingPayable.dueDate.split('T')[0] : '');
      setBillNumber(editingPayable.billNumber || '');
      setCategory(editingPayable.category || PAYABLE_CATEGORIES[0]);
      setDescription(editingPayable.description || '');
      setAmountRupees(paiseToRupees(editingPayable.totalAmount || 0));
      setPaymentStatus(editingPayable.paymentStatus === 'paid' ? 'paid' : 'unpaid');
      setNotes(editingPayable.notes || '');
    } else {
      setAccountId(activeAccountId !== 'all' ? activeAccountId : accounts[0]?._id || '');
      setVendor(initialVendorId || vendors[0]?._id || '');
      setPayableDate(new Date().toISOString().split('T')[0]);
      setDueDate('');
      setBillNumber('');
      setCategory(PAYABLE_CATEGORIES[0]);
      setDescription('');
      setAmountRupees(0);
      setPaymentStatus('unpaid');
      setNotes('');
    }
  }, [isOpen, editingPayable, initialVendorId]);

  const createMut = useMutation({
    mutationFn: (payload: Parameters<typeof stockPurchasesApi.createPayable>[0]) =>
      stockPurchasesApi.createPayable(payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['vendor-payables'] });
      qc.invalidateQueries({ queryKey: ['payable-ledger'] });
      qc.invalidateQueries({ queryKey: ['vendor-ledger'] });
      qc.invalidateQueries({ queryKey: ['accounting-summary'] });
      toast.success('Payable entry added to ledger!');
      onClose();
    },
    onError: (err: any) => toast.error(err?.response?.data?.message || 'Failed to add payable entry'),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Partial<VendorPayable> }) =>
      stockPurchasesApi.updatePayable(id, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['vendor-payables'] });
      qc.invalidateQueries({ queryKey: ['payable-ledger'] });
      qc.invalidateQueries({ queryKey: ['vendor-ledger'] });
      qc.invalidateQueries({ queryKey: ['accounting-summary'] });
      toast.success('Payable entry updated!');
      onClose();
    },
    onError: (err: any) => toast.error(err?.response?.data?.message || 'Failed to update payable'),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!accountId) {
      toast.error('Please select a Business Account (GSTIN)');
      return;
    }
    if (!vendor) {
      toast.error('Please select a Vendor');
      return;
    }
    if (!amountRupees || amountRupees <= 0) {
      toast.error('Enter a payable amount greater than ₹0');
      return;
    }

    const totalPaise = rupeesToPaise(amountRupees);
    if (editingPayable) {
      updateMut.mutate({
        id: editingPayable._id,
        payload: {
          vendor,
          payableDate,
          dueDate: dueDate || undefined,
          billNumber: billNumber.trim() || undefined,
          category,
          description: description.trim() || category,
          totalAmount: totalPaise,
          paymentStatus,
          notes: notes.trim() || undefined,
        },
      });
    } else {
      createMut.mutate({
        businessAccount: accountId,
        vendor,
        payableDate,
        dueDate: dueDate || undefined,
        billNumber: billNumber.trim() || undefined,
        category,
        description: description.trim() || category,
        totalAmount: totalPaise,
        paymentStatus,
        notes: notes.trim() || undefined,
      });
    }
  };

  const isPending = createMut.isPending || updateMut.isPending;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={editingPayable ? 'Edit Payable Entry' : 'Add Vendor Payable Entry (Debit Bill)'}
      size="md"
      footer={
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} className="btn-secondary">
            Cancel
          </button>
          <button
            form="add-payable-form"
            type="submit"
            disabled={isPending}
            className="btn-primary min-w-[150px] flex items-center justify-center gap-1.5"
          >
            {isPending && <Loader2 className="w-4 h-4 animate-spin" />}
            {isPending
              ? 'Saving...'
              : editingPayable
              ? 'Update Payable'
              : `Save Payable (${formatCurrency(rupeesToPaise(amountRupees || 0))})`}
          </button>
        </div>
      }
    >
      <form id="add-payable-form" onSubmit={handleSubmit} className="space-y-4">
        <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 flex items-start gap-2">
          <Receipt className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <span>
            Record any supplier bill, opening khaata balance, packaging/bottle invoice, or non-stock payable here without altering finished perfume bottle stock counts.
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="label text-xs font-bold">Vendor *</label>
            <select
              value={vendor}
              onChange={(e) => setVendor(e.target.value)}
              className="select font-semibold"
              required
            >
              <option value="">Select vendor...</option>
              {vendors.map((v) => (
                <option key={v._id} value={v._id}>
                  {v.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label text-xs font-bold">Business Account (GSTIN) *</label>
            <select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="select font-medium"
              required
            >
              <option value="">Select GSTIN Account...</option>
              {accounts.map((acc) => (
                <option key={acc._id} value={acc._id}>
                  {acc.tradeName || acc.name} ({acc.gstin})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="label text-xs font-bold">Category *</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="select"
            >
              {PAYABLE_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label text-xs font-bold">Bill / Invoice #</label>
            <input
              type="text"
              value={billNumber}
              onChange={(e) => setBillNumber(e.target.value)}
              placeholder="e.g. PKG-102 or OB-01"
              className="input font-mono"
            />
          </div>
        </div>

        <div>
          <label className="label text-xs font-bold">Description / Particulars *</label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. 1000 perfume cartons & stickers / Previous pending khaata"
            className="input"
            required
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="label text-xs font-bold">Payable Amount (₹) *</label>
            <input
              type="number"
              min="1"
              step="0.01"
              value={amountRupees || ''}
              onChange={(e) => setAmountRupees(Number(e.target.value))}
              placeholder="e.g. 10000"
              className="input font-bold text-base"
              required
            />
          </div>
          <div>
            <label className="label text-xs font-bold">Bill Date *</label>
            <input
              type="date"
              value={payableDate}
              onChange={(e) => setPayableDate(e.target.value)}
              className="input"
              required
            />
          </div>
          <div>
            <label className="label text-xs">Due Date (Optional)</label>
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="input"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="label text-xs font-bold">Initial Status</label>
            <select
              value={paymentStatus}
              onChange={(e) => setPaymentStatus(e.target.value as 'unpaid' | 'paid')}
              className="select"
              disabled={Boolean(editingPayable && (editingPayable.payments?.length || 0) > 0)}
            >
              <option value="unpaid">Unpaid (Balance Due)</option>
              <option value="paid">Paid Immediately</option>
            </select>
          </div>
          <div>
            <label className="label text-xs">Notes</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional remarks..."
              className="input"
            />
          </div>
        </div>
      </form>
    </Modal>
  );
};

export default AddPayableModal;

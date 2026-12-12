import React, { useState, useEffect, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  User,
  CheckCircle2,
  Loader2,
  IndianRupee,
  Calendar,
  Layers,
  AlertCircle,
} from 'lucide-react';
import Modal from './Modal';
import { stockPurchasesApi, vendorsApi } from '../../services/inventory.service';
import { partnersApi } from '../../services/expenses.service';
import { useAccountStore } from '../../store/accountStore';
import { formatCurrency, formatDate, paiseToRupees, rupeesToPaise } from '../../lib/utils';
import toast from 'react-hot-toast';
import type {
  Vendor,
  Partner,
  PaymentMode,
  StockVendorDueSummary,
  StockPurchase,
  VendorPayable,
} from '../../types';

interface RecordVendorPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialVendorId?: string;
  vendorSummaries?: StockVendorDueSummary[];
  onSuccess?: () => void;
}

type AllocationChoice = 'fifo' | 'specific' | 'advance';

export const RecordVendorPaymentModal: React.FC<RecordVendorPaymentModalProps> = ({
  isOpen,
  onClose,
  initialVendorId,
  vendorSummaries = [],
  onSuccess,
}) => {
  const qc = useQueryClient();
  const { activeAccountId, accounts } = useAccountStore();

  const { data: vendorsData } = useQuery({ queryKey: ['vendors'], queryFn: () => vendorsApi.list() });
  const { data: partnersData } = useQuery({ queryKey: ['partners'], queryFn: () => partnersApi.list() });
  const { data: summaryData } = useQuery({
    queryKey: ['accounting-summary', activeAccountId],
    queryFn: () =>
      stockPurchasesApi.getAccountingSummary({
        accountId: activeAccountId === 'all' ? undefined : activeAccountId,
      }),
    enabled: vendorSummaries.length === 0 && isOpen,
  });

  const vendors: Vendor[] = vendorsData?.data?.data || [];
  const partners: Partner[] = partnersData?.data?.data || [];
  const summaries: StockVendorDueSummary[] =
    vendorSummaries.length > 0 ? vendorSummaries : summaryData?.data?.data?.vendors || [];

  const [vendorId, setVendorId] = useState<string>('');
  const [accountId, setAccountId] = useState<string>('');
  const [amountRupees, setAmountRupees] = useState<number>(10000);
  const [paymentDate, setPaymentDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [paidBy, setPaidBy] = useState<'business' | 'partner'>('business');
  const [paidByPartner, setPaidByPartner] = useState<string>('');
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('upi');
  const [referenceNumber, setReferenceNumber] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [allocationMode, setAllocationMode] = useState<AllocationChoice>('fifo');
  const [selectedBillKeys, setSelectedBillKeys] = useState<string[]>([]);

  // Initialize form defaults when modal opens
  useEffect(() => {
    if (!isOpen) return;
    const defaultVendor =
      initialVendorId ||
      summaries.find((v) => v.totalDue > 0)?.vendorId ||
      vendors[0]?._id ||
      '';
    setVendorId(defaultVendor);

    const defaultAccount =
      activeAccountId !== 'all' ? activeAccountId : accounts[0]?._id || '';
    setAccountId(defaultAccount);

    const matchSum = summaries.find((s) => s.vendorId === defaultVendor);
    if (matchSum && matchSum.totalDue > 0) {
      setAmountRupees(Math.min(10000, paiseToRupees(matchSum.totalDue)));
    } else {
      setAmountRupees(10000);
    }

    setPaymentDate(new Date().toISOString().split('T')[0]);
    setPaidBy('business');
    setPaidByPartner('');
    setPaymentMode('upi');
    setReferenceNumber('');
    setNotes('');
    setAllocationMode('fifo');
    setSelectedBillKeys([]);
  }, [isOpen, initialVendorId]);

  const activeVendorSummary = useMemo(
    () => summaries.find((s) => s.vendorId === vendorId),
    [summaries, vendorId]
  );

  // Fetch unpaid bills for selected vendor when user toggles "Select Specific Bills"
  const { data: spListRes } = useQuery({
    queryKey: ['stock-purchases-unpaid-picker', vendorId, accountId],
    queryFn: () =>
      stockPurchasesApi.list({
        accountId: accountId || (activeAccountId === 'all' ? undefined : activeAccountId),
      }),
    enabled: isOpen && allocationMode === 'specific' && Boolean(vendorId),
  });

  const { data: vpListRes } = useQuery({
    queryKey: ['vendor-payables-unpaid-picker', vendorId, accountId],
    queryFn: () =>
      stockPurchasesApi.listPayables({
        accountId: accountId || (activeAccountId === 'all' ? undefined : activeAccountId),
        vendorId,
      }),
    enabled: isOpen && allocationMode === 'specific' && Boolean(vendorId),
  });

  const openBillsForVendor = useMemo(() => {
    const spList: StockPurchase[] = spListRes?.data?.data || [];
    const vpList: VendorPayable[] = vpListRes?.data?.data || [];

    const bills: Array<{
      key: string;
      targetType: 'StockPurchase' | 'VendorPayable';
      targetId: string;
      date: string;
      label: string;
      dueAmount: number;
    }> = [];

    for (const sp of spList) {
      const spVendId = typeof sp.vendor === 'object' ? sp.vendor._id : sp.vendor;
      if (spVendId !== vendorId) continue;
      const paid = sp.paidAmount !== undefined ? sp.paidAmount : sp.paymentStatus === 'paid' ? sp.totalAmount : 0;
      const due = sp.dueAmount !== undefined ? sp.dueAmount : Math.max(0, sp.totalAmount - paid);
      if (due > 0) {
        bills.push({
          key: `StockPurchase:${sp._id}`,
          targetType: 'StockPurchase',
          targetId: sp._id,
          date: sp.purchaseDate,
          label: `Stock Bill #${sp.vendorInvoiceNumber || sp._id.slice(-6)}`,
          dueAmount: due,
        });
      }
    }

    for (const vp of vpList) {
      const vpVendId = typeof vp.vendor === 'object' ? vp.vendor._id : vp.vendor;
      if (vpVendId !== vendorId) continue;
      const paid = vp.paidAmount !== undefined ? vp.paidAmount : vp.paymentStatus === 'paid' ? vp.totalAmount : 0;
      const due = vp.dueAmount !== undefined ? vp.dueAmount : Math.max(0, vp.totalAmount - paid);
      if (due > 0) {
        bills.push({
          key: `VendorPayable:${vp._id}`,
          targetType: 'VendorPayable',
          targetId: vp._id,
          date: vp.payableDate,
          label: `${vp.category} ${vp.billNumber ? `#${vp.billNumber}` : ''}`,
          dueAmount: due,
        });
      }
    }

    return bills.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  }, [spListRes, vpListRes, vendorId]);

  const mutation = useMutation({
    mutationFn: (payload: Parameters<typeof stockPurchasesApi.recordVendorPayment>[0]) =>
      stockPurchasesApi.recordVendorPayment(payload),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['stock-purchases'] });
      qc.invalidateQueries({ queryKey: ['vendor-payables'] });
      qc.invalidateQueries({ queryKey: ['vendor-payments'] });
      qc.invalidateQueries({ queryKey: ['payable-ledger'] });
      qc.invalidateQueries({ queryKey: ['vendor-ledger'] });
      qc.invalidateQueries({ queryKey: ['accounting-summary'] });
      qc.invalidateQueries({ queryKey: ['expenses'] });
      qc.invalidateQueries({ queryKey: ['partners'] });
      qc.invalidateQueries({ queryKey: ['partner-balance'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });

      toast.success(res?.data?.message || 'Vendor payment recorded successfully!');
      onSuccess?.();
      onClose();
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || 'Failed to record vendor payment');
    },
  });

  const amountPaise = rupeesToPaise(amountRupees || 0);
  const vendorDuePaise = activeVendorSummary?.totalDue || 0;
  const advanceCreatedPaise =
    allocationMode === 'advance'
      ? amountPaise
      : Math.max(0, amountPaise - vendorDuePaise);
  const billSettledPaise = Math.max(0, amountPaise - advanceCreatedPaise);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!vendorId) {
      toast.error('Please select a vendor');
      return;
    }
    if (!accountId) {
      toast.error('Please select a business account (GSTIN)');
      return;
    }
    if (!amountRupees || amountRupees <= 0) {
      toast.error('Please enter a payment amount greater than ₹0');
      return;
    }
    if (paidBy === 'partner' && !paidByPartner) {
      toast.error('Please select which partner paid');
      return;
    }
    if (allocationMode === 'specific' && selectedBillKeys.length === 0) {
      toast.error('Select at least one bill or choose Auto-Apply FIFO');
      return;
    }

    const selectedBills =
      allocationMode === 'specific'
        ? selectedBillKeys.map((key) => {
            const [targetType, targetId] = key.split(':') as ['StockPurchase' | 'VendorPayable', string];
            return { targetType, targetId };
          })
        : undefined;

    mutation.mutate({
      businessAccount: accountId,
      vendorId,
      amount: amountPaise,
      paymentDate,
      paidBy,
      paidByPartner: paidBy === 'partner' ? paidByPartner : undefined,
      paymentMode,
      referenceNumber: referenceNumber.trim() || undefined,
      notes: notes.trim() || undefined,
      allocationMode,
      selectedBills,
      allowAdvance: true,
    });
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Record Vendor Payment (Credit)"
      size="lg"
      footer={
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} className="btn-secondary">
            Cancel
          </button>
          <button
            form="record-vendor-payment-form"
            type="submit"
            disabled={mutation.isPending}
            className="btn-primary bg-emerald-600 hover:bg-emerald-700 min-w-[160px] flex items-center justify-center gap-1.5"
          >
            {mutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
            {mutation.isPending
              ? 'Recording...'
              : `Confirm Pay (${formatCurrency(amountPaise)})`}
          </button>
        </div>
      }
    >
      <form id="record-vendor-payment-form" onSubmit={handleSubmit} className="space-y-4">
        {/* Top Row: Business Account + Vendor */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="label text-xs font-bold text-gray-800">Vendor / Supplier *</label>
            <select
              value={vendorId}
              onChange={(e) => {
                setVendorId(e.target.value);
                setSelectedBillKeys([]);
              }}
              className="select font-semibold text-gray-900"
              required
            >
              <option value="">Select vendor...</option>
              {vendors.map((v) => {
                const s = summaries.find((item) => item.vendorId === v._id);
                const due = s?.totalDue || 0;
                const adv = (s?.netBalance ?? 0) < 0 ? Math.abs(s?.netBalance ?? 0) : 0;
                return (
                  <option key={v._id} value={v._id}>
                    {v.name}{' '}
                    {due > 0
                      ? `(Due: ${formatCurrency(due)})`
                      : adv > 0
                      ? `(Advance: ${formatCurrency(adv)})`
                      : '(Settled)'}
                  </option>
                );
              })}
            </select>
          </div>

          <div>
            <label className="label text-xs font-bold text-gray-800">Business Account (GSTIN) *</label>
            <select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="select text-gray-900 font-medium"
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

        {/* Vendor Standing Strip */}
        {activeVendorSummary && (
          <div className="p-3 bg-gray-50 rounded-xl border border-gray-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-3">
              <div>
                <span className="text-gray-500 block text-[10px] uppercase font-semibold">Total Bills (Dr)</span>
                <span className="font-bold text-gray-900">
                  {formatCurrency(activeVendorSummary.totalDebit ?? activeVendorSummary.totalPurchased)}
                </span>
              </div>
              <div className="h-6 w-px bg-gray-200" />
              <div>
                <span className="text-gray-500 block text-[10px] uppercase font-semibold">Paid So Far (Cr)</span>
                <span className="font-bold text-emerald-700">
                  {formatCurrency(activeVendorSummary.totalPaid)}
                </span>
              </div>
            </div>
            <div className="text-right">
              <span className="text-gray-500 block text-[10px] uppercase font-semibold">Current Payable Due</span>
              <span
                className={`text-sm font-extrabold ${
                  vendorDuePaise > 0 ? 'text-rose-600' : 'text-emerald-700'
                }`}
              >
                {formatCurrency(vendorDuePaise)}
              </span>
            </div>
          </div>
        )}

        {/* Amount + Payment Date + Quick Amount Buttons */}
        <div className="space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label font-bold text-gray-800 flex items-center gap-1">
                <IndianRupee className="w-3.5 h-3.5 text-emerald-600" />
                Payment Amount (₹) *
              </label>
              <input
                type="number"
                min="1"
                step="0.01"
                value={amountRupees || ''}
                onChange={(e) => setAmountRupees(Number(e.target.value))}
                className="input font-extrabold text-base bg-white border-emerald-300 focus:ring-emerald-500"
                placeholder="e.g. 10000"
                required
              />
            </div>

            <div>
              <label className="label font-bold text-gray-800 flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5 text-primary-600" />
                Payment Date *
              </label>
              <input
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="input font-semibold"
                required
              />
            </div>
          </div>

          {/* Quick Amount Preset Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-gray-500 mr-1">Quick Pay:</span>
            {[2000, 5000, 10000, 20000, 50000].map((val) => (
              <button
                key={val}
                type="button"
                onClick={() => setAmountRupees(val)}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold border transition cursor-pointer ${
                  amountRupees === val
                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                    : 'bg-white text-gray-700 border-gray-200 hover:border-emerald-300 hover:text-emerald-700'
                }`}
              >
                ₹{val.toLocaleString('en-IN')}
              </button>
            ))}
            {vendorDuePaise > 0 && (
              <button
                type="button"
                onClick={() => setAmountRupees(paiseToRupees(vendorDuePaise))}
                className="px-2.5 py-1 rounded-md text-xs font-bold bg-primary-50 hover:bg-primary-100 text-primary-700 border border-primary-200 transition cursor-pointer"
              >
                ⚡ Full Due ({formatCurrency(vendorDuePaise)})
              </button>
            )}
          </div>
        </div>

        {/* Allocation Strategy */}
        <div className="p-3 bg-indigo-50/50 rounded-xl border border-indigo-200/80 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <label className="text-xs font-bold text-indigo-950 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-indigo-600" />
              Payment Entry Mode
            </label>
            <div className="flex items-center gap-1 bg-white p-0.5 rounded-lg border border-indigo-200">
              {(
                [
                  { id: 'fifo', label: 'Running Account (Recommended)' },
                  { id: 'advance', label: 'Advance Only' },
                  { id: 'specific', label: 'Pick Specific Bills' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAllocationMode(opt.id)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer ${
                    allocationMode === opt.id
                      ? 'bg-indigo-600 text-white shadow-2xs'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {allocationMode === 'specific' && (
            <div className="max-h-36 overflow-y-auto bg-white rounded-lg border border-indigo-200 divide-y divide-gray-100">
              {openBillsForVendor.length === 0 ? (
                <div className="p-3 text-center text-xs text-gray-400">
                  No unpaid bills found for this vendor. Payment will be stored as Advance Credit.
                </div>
              ) : (
                openBillsForVendor.map((b) => {
                  const checked = selectedBillKeys.includes(b.key);
                  return (
                    <label
                      key={b.key}
                      className="flex items-center justify-between p-2 text-xs hover:bg-indigo-50/40 cursor-pointer"
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedBillKeys((prev) => [...prev, b.key]);
                            } else {
                              setSelectedBillKeys((prev) => prev.filter((k) => k !== b.key));
                            }
                          }}
                          className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span className="font-semibold text-gray-800">{b.label}</span>
                        <span className="text-[11px] text-gray-400">{formatDate(b.date)}</span>
                      </div>
                      <span className="font-mono font-bold text-rose-600">
                        Due: {formatCurrency(b.dueAmount)}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          )}

          {amountPaise > 0 && (
            <div className="text-[11px] text-indigo-900 flex items-start gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <span>
                {allocationMode === 'advance' ? (
                  <>
                    Records <strong>1 payment entry of {formatCurrency(amountPaise)}</strong> on{' '}
                    <strong>{formatDate(paymentDate)}</strong> as{' '}
                    <strong>Advance / On-Account Credit</strong>.
                  </>
                ) : advanceCreatedPaise > 0 ? (
                  <>
                    Records <strong>1 payment entry of {formatCurrency(amountPaise)}</strong> on{' '}
                    <strong>{formatDate(paymentDate)}</strong> ({formatCurrency(billSettledPaise)} adjusts vendor due +{' '}
                    <strong>{formatCurrency(advanceCreatedPaise)}</strong> advance credit).
                  </>
                ) : (
                  <>
                    Records <strong>1 single payment entry of {formatCurrency(amountPaise)}</strong> on{' '}
                    <strong>{formatDate(paymentDate)}</strong> (not split into bill-wise rows). Remaining vendor due:{' '}
                    <strong>{formatCurrency(Math.max(0, vendorDuePaise - amountPaise))}</strong>.
                  </>
                )}
              </span>
            </div>
          )}
        </div>

        {/* Payer Source Selector: Business vs Partner */}
        <div>
          <label className="label font-bold text-gray-800 text-xs">Payment Paid By (Source) *</label>
          <div className="grid grid-cols-2 gap-3 mt-1">
            <button
              type="button"
              onClick={() => {
                setPaidBy('business');
                setPaidByPartner('');
              }}
              className={`p-3 rounded-xl border text-left transition-all flex items-center gap-2.5 cursor-pointer ${
                paidBy === 'business'
                  ? 'bg-blue-50/80 border-blue-500 text-blue-900 shadow-xs ring-1 ring-blue-500'
                  : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
              }`}
            >
              <div
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                  paidBy === 'business' ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-500'
                }`}
              >
                <Building2 className="w-4 h-4" />
              </div>
              <div>
                <p className="font-bold text-xs">Business Account</p>
                <p className="text-[10px] text-gray-500">Company Bank / Cash</p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setPaidBy('partner');
                if (!paidByPartner && partners.length > 0) {
                  setPaidByPartner(partners[0]._id);
                }
              }}
              className={`p-3 rounded-xl border text-left transition-all flex items-center gap-2.5 cursor-pointer ${
                paidBy === 'partner'
                  ? 'bg-amber-50/80 border-amber-500 text-amber-900 shadow-xs ring-1 ring-amber-500'
                  : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
              }`}
            >
              <div
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                  paidBy === 'partner' ? 'bg-amber-600 text-white' : 'bg-gray-100 text-gray-500'
                }`}
              >
                <User className="w-4 h-4" />
              </div>
              <div>
                <p className="font-bold text-xs">Partner / Person</p>
                <p className="text-[10px] text-gray-500">Paid from personal funds</p>
              </div>
            </button>
          </div>
        </div>

        {paidBy === 'partner' && (
          <div className="p-3 bg-amber-50/80 rounded-xl border border-amber-200 space-y-1.5">
            <label className="label font-bold text-amber-900 text-xs">Which Partner Paid? *</label>
            <select
              value={paidByPartner}
              onChange={(e) => setPaidByPartner(e.target.value)}
              className="select bg-white border-amber-300 font-semibold text-gray-800"
            >
              <option value="">Select Partner / Person Name</option>
              {partners.map((p) => (
                <option key={p._id} value={p._id}>
                  {p.name}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-amber-800 flex items-center gap-1">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              Auto-logged in Partner Settlements for reimbursement.
            </p>
          </div>
        )}

        {/* Payment Mode + Reference + Notes */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="label font-semibold text-xs">Payment Mode *</label>
            <select
              value={paymentMode}
              onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}
              className="select text-xs sm:text-sm font-medium"
            >
              <option value="upi">UPI (GPay / PhonePe)</option>
              <option value="bank_transfer">Bank Transfer (NEFT/IMPS)</option>
              <option value="cash">Cash</option>
              <option value="cheque">Cheque</option>
              <option value="other">Other</option>
            </select>
          </div>
          <div>
            <label className="label text-xs">UTR / Reference #</label>
            <input
              type="text"
              value={referenceNumber}
              onChange={(e) => setReferenceNumber(e.target.value)}
              placeholder="e.g. UPI-99887766"
              className="input font-mono text-sm"
            />
          </div>
          <div>
            <label className="label text-xs">Payment Notes</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Paid ₹10k to vendor"
              className="input text-sm"
            />
          </div>
        </div>
      </form>
    </Modal>
  );
};

export default RecordVendorPaymentModal;

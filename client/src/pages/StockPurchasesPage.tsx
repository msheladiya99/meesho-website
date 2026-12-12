import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  Plus, Edit2, Trash2, TruckIcon, Search, Eye,
  Package, CreditCard, Calendar, AlertCircle, Loader2,
  CheckCircle2, Building2, Receipt, ArrowRight, Clock,
  Check, X, BookOpen, ArrowUpRight, ArrowDownLeft, FileText, User,
  Download, Wallet, Layers
} from 'lucide-react';
import { useForm } from 'react-hook-form';
import { stockPurchasesApi, vendorsApi } from '../services/inventory.service';
import { partnersApi } from '../services/expenses.service';
import { useAccountStore } from '../store/accountStore';
import { formatCurrency, formatDate, rupeesToPaise, paiseToRupees, dateRangePresets, calculateNextInvoiceNumber } from '../lib/utils';
import DateRangePicker from '../components/ui/DateRangePicker';
import Modal from '../components/ui/Modal';
import RecordVendorPaymentModal from '../components/ui/RecordVendorPaymentModal';
import AddPayableModal from '../components/ui/AddPayableModal';
import { EmptyState, LoadingSpinner, ConfirmDialog } from '../components/ui/Feedback';
import { Pagination, TableSummaryStatus } from '../components/ui/Pagination';
import toast from 'react-hot-toast';
import type {
  DateRange,
  StockPurchase,
  Vendor,
  Partner,
  PaymentMode,
  VendorPayable,
  VendorPaymentRecord,
} from '../types';

interface FormData {
  businessAccount?: string;
  purchaseDate: string;
  vendor: string;
  vendorInvoiceNumber?: string;
  totalQuantity: number;
  purchasePricePerUnit: number;
  discount: number;
  additionalCosts: number;
  taxAmount: number;
  paymentStatus: 'paid' | 'partial' | 'unpaid';
  notes?: string;
}

interface PayableBillSummaryRow {
  kind: 'stock' | 'payable';
  _id: string;
  date: string;
  vendorId: string;
  vendorName: string;
  invoiceNumber?: string;
  categoryOrQtyLabel: string;
  unitPricePaise?: number;
  description?: string;
  totalAmount: number;
  paidAmount: number;
  dueAmount: number;
  paymentStatus: 'paid' | 'partial' | 'unpaid';
  stockPurchase?: StockPurchase;
  vendorPayable?: VendorPayable;
}

const paymentColors: Record<string, string> = {
  paid: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  partial: 'bg-amber-50 text-amber-700 border-amber-200',
  unpaid: 'bg-rose-50 text-rose-700 border-rose-200'
};

const StockPurchasesPage: React.FC = () => {
  const { activeAccountId, accounts } = useAccountStore();
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [dateRange, setDateRange] = useState<DateRange>(dateRangePresets().allTime);
  const [search, setSearch] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<string>('all');
  const [billKindFilter, setBillKindFilter] = useState<'all' | 'stock' | 'payable'>('all');
  const [selectedVendorFilter, setSelectedVendorFilter] = useState<string>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Tab View: 'invoices' | 'payments' | 'ledger'
  const initialTab = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState<'invoices' | 'payments' | 'ledger'>(
    initialTab === 'payments' || initialTab === 'ledger' ? initialTab : 'invoices'
  );

  // Sync URL query params if navigating from Vendors/Payments page
  useEffect(() => {
    const qTab = searchParams.get('tab');
    const qVendor = searchParams.get('vendorId');
    const qPayVendor = searchParams.get('payVendor');

    if (qTab === 'invoices' || qTab === 'payments' || qTab === 'ledger') {
      setActiveTab(qTab);
    }
    if (qVendor) {
      setLedgerVendorId(qVendor);
      if (!qTab) setActiveTab('ledger');
    }
    if (qPayVendor) {
      setVendorPayModalTarget(qPayVendor);
      setIsVendorPaymentModalOpen(true);
    }
  }, [searchParams]);

  const [viewingPurchase, setViewingPurchase] = useState<StockPurchase | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingPurchase, setEditingPurchase] = useState<StockPurchase | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  // Unified Vendor Payment Modal & Payable Entry Modal State
  const [isVendorPaymentModalOpen, setIsVendorPaymentModalOpen] = useState(false);
  const [vendorPayModalTarget, setVendorPayModalTarget] = useState<string | undefined>(undefined);
  const [isPayableModalOpen, setIsPayableModalOpen] = useState(false);
  const [editingPayable, setEditingPayable] = useState<VendorPayable | null>(null);
  const [deletePayableId, setDeletePayableId] = useState<string | null>(null);

  // Single Bill / Invoice Record Payment Modal State (Stock Purchase or General Payable)
  const [payingBill, setPayingBill] = useState<{
    kind: 'stock' | 'payable';
    _id: string;
    label: string;
    vendorName: string;
    date: string;
    totalAmount: number;
    paidAmount: number;
    dueAmount: number;
  } | null>(null);
  const [paymentAmount, setPaymentAmount] = useState<number>(0);
  const [paymentDate, setPaymentDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [paymentPaidBy, setPaymentPaidBy] = useState<'business' | 'partner'>('business');
  const [paidByPartner, setPaidByPartner] = useState<string>('');
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('upi');
  const [referenceNumber, setReferenceNumber] = useState<string>('');
  const [paymentNotes, setPaymentNotes] = useState<string>('');
  const [deletePaymentTarget, setDeletePaymentTarget] = useState<{ purchaseId: string; paymentId: string; amount: number; invoiceNo?: string } | null>(null);
  const [deleteUnifiedPaymentTarget, setDeleteUnifiedPaymentTarget] = useState<VendorPaymentRecord | null>(null);
  const [expandedAllocIds, setExpandedAllocIds] = useState<Record<string, boolean>>({});

  // Payments Made Tab Filters
  const [paySearch, setPaySearch] = useState('');
  const [payVendorFilter, setPayVendorFilter] = useState('all');
  const [payPaidByFilter, setPayPaidByFilter] = useState('all');
  const [payModeFilter, setPayModeFilter] = useState('all');
  const [payPage, setPayPage] = useState(1);

  // Ledger Tab State ('all' = All Vendors Combined, or specific vendorId)
  const [ledgerVendorId, setLedgerVendorId] = useState<string>('all');
  const [ledgerEntryType, setLedgerEntryType] = useState<'all' | 'debit' | 'credit'>('all');
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [popupLedgerVendorId, setPopupLedgerVendorId] = useState<string>('');
  const [isLedgerModalOpen, setIsLedgerModalOpen] = useState<boolean>(false);

  const accountParam = activeAccountId === 'all' ? undefined : activeAccountId;

  const params = {
    accountId: accountParam,
    startDate: dateRange.startDate,
    endDate: dateRange.endDate,
  };

  // Live all-time Accounts Payable accounting summary (KPI cards & Vendor Outstanding chips)
  const { data: summaryRes } = useQuery({
    queryKey: ['accounting-summary', activeAccountId],
    queryFn: () => stockPurchasesApi.getAccountingSummary({ accountId: accountParam }),
  });

  const { data, isLoading } = useQuery({
    queryKey: ['stock-purchases', params],
    queryFn: () => stockPurchasesApi.list(params),
  });

  const { data: payablesRes, isLoading: isPayablesLoading } = useQuery({
    queryKey: ['vendor-payables', params],
    queryFn: () => stockPurchasesApi.listPayables(params),
  });

  const vendorPaymentsParams = {
    accountId: accountParam,
    vendorId: payVendorFilter === 'all' ? undefined : payVendorFilter,
    paidBy: payPaidByFilter === 'all' ? undefined : payPaidByFilter,
    paymentMode: payModeFilter === 'all' ? undefined : payModeFilter,
    search: paySearch.trim() || undefined,
    startDate: dateRange.startDate,
    endDate: dateRange.endDate,
    page: payPage,
    limit: 20,
  };

  const { data: vendorPaymentsRes, isLoading: isPaymentsListLoading } = useQuery({
    queryKey: ['vendor-payments', vendorPaymentsParams],
    queryFn: () => stockPurchasesApi.listVendorPayments(vendorPaymentsParams).then((res) => res.data),
    enabled: activeTab === 'payments',
  });

  const { data: vendorsData } = useQuery({ queryKey: ['vendors'], queryFn: () => vendorsApi.list() });
  const { data: partnersData } = useQuery({ queryKey: ['partners'], queryFn: () => partnersApi.list() });

  const { data: nextInvoiceRes } = useQuery({
    queryKey: ['next-invoice-number', activeAccountId],
    queryFn: () => stockPurchasesApi.getNextInvoiceNumber({ accountId: accountParam }),
  });

  const rawPurchases: StockPurchase[] = data?.data?.data || [];
  const rawPayables: VendorPayable[] = payablesRes?.data?.data || [];
  const vendors: Vendor[] = vendorsData?.data?.data || [];
  const partners: Partner[] = partnersData?.data?.data || [];
  const accountingSummary = summaryRes?.data?.data;

  // Keep viewingPurchase synced if data updates
  const activeViewingPurchase = useMemo(() => {
    if (!viewingPurchase) return null;
    return rawPurchases.find(p => p._id === viewingPurchase._id) || viewingPurchase;
  }, [viewingPurchase, rawPurchases]);

  // Determine next sequential bill/invoice number
  const nextSequenceNumber = useMemo(() => {
    if (nextInvoiceRes?.data?.data?.nextInvoiceNumber) {
      return nextInvoiceRes.data.data.nextInvoiceNumber;
    }
    const invoices = rawPurchases.map(p => p.vendorInvoiceNumber).filter(Boolean) as string[];
    return calculateNextInvoiceNumber(invoices);
  }, [nextInvoiceRes, rawPurchases]);

  // Overall Statistics (prefer live backend summary across all Stock + Payable bills & Advance credits)
  const totalInvoiced = accountingSummary?.totalInvoiced ?? (accountingSummary?.totalPurchased ?? rawPurchases.reduce((s, p) => s + (p.totalAmount || 0), 0));
  const totalPaid = accountingSummary?.totalPaid ?? rawPurchases.reduce((s, p) => {
    const paid = p.paidAmount !== undefined ? p.paidAmount : (p.paymentStatus === 'paid' ? p.totalAmount : 0);
    return s + paid;
  }, 0);
  const totalDue = accountingSummary?.totalDue ?? rawPurchases.reduce((s, p) => {
    const paid = p.paidAmount !== undefined ? p.paidAmount : (p.paymentStatus === 'paid' ? p.totalAmount : 0);
    const due = p.dueAmount !== undefined ? p.dueAmount : Math.max(0, (p.totalAmount || 0) - paid);
    return s + due;
  }, 0);

  const totalUnits = useMemo(() => {
    return rawPurchases.reduce((sum, p) => {
      if (p.totalQuantity) return sum + p.totalQuantity;
      const pItems = Array.isArray(p.items) ? p.items : [];
      return sum + pItems.reduce((iSum: number, item: any) => iSum + (item.quantityPurchased || 0), 0);
    }, 0);
  }, [rawPurchases]);

  // Combine Stock Purchases + General Vendor Payables into unified Bills list
  const combinedBills = useMemo<PayableBillSummaryRow[]>(() => {
    const rows: PayableBillSummaryRow[] = [];

    for (const p of rawPurchases) {
      const vend = typeof p.vendor === 'object' ? p.vendor : vendors.find(v => v._id === p.vendor);
      const vendorId = typeof p.vendor === 'object' ? p.vendor._id : p.vendor;
      const rowQty = p.totalQuantity || (Array.isArray(p.items) ? p.items.reduce((acc: number, it: any) => acc + (it.quantityPurchased || 0), 0) : 0);
      const rowUnitPrice = p.purchasePricePerUnit !== undefined && p.purchasePricePerUnit > 0
        ? p.purchasePricePerUnit
        : (rowQty > 0 ? Math.round(p.totalAmount / rowQty) : 0);
      const paidAmt = p.paidAmount !== undefined ? p.paidAmount : (p.paymentStatus === 'paid' ? p.totalAmount : 0);
      const dueAmt = p.dueAmount !== undefined ? p.dueAmount : Math.max(0, p.totalAmount - paidAmt);

      rows.push({
        kind: 'stock',
        _id: p._id,
        date: p.purchaseDate,
        vendorId: vendorId as string,
        vendorName: (vend as Vendor)?.name || '—',
        invoiceNumber: p.vendorInvoiceNumber,
        categoryOrQtyLabel: `${rowQty}u`,
        unitPricePaise: rowUnitPrice,
        description: 'Stock Purchase',
        totalAmount: p.totalAmount,
        paidAmount: paidAmt,
        dueAmount: dueAmt,
        paymentStatus: p.paymentStatus,
        stockPurchase: p,
      });
    }

    for (const vp of rawPayables) {
      const vend = typeof vp.vendor === 'object' ? vp.vendor : vendors.find(v => v._id === vp.vendor);
      const vendorId = typeof vp.vendor === 'object' ? vp.vendor._id : vp.vendor;
      const paidAmt = vp.paidAmount !== undefined ? vp.paidAmount : (vp.paymentStatus === 'paid' ? vp.totalAmount : 0);
      const dueAmt = vp.dueAmount !== undefined ? vp.dueAmount : Math.max(0, vp.totalAmount - paidAmt);

      rows.push({
        kind: 'payable',
        _id: vp._id,
        date: vp.payableDate,
        vendorId: vendorId as string,
        vendorName: (vend as Vendor)?.name || '—',
        invoiceNumber: vp.billNumber,
        categoryOrQtyLabel: vp.category,
        description: vp.description,
        totalAmount: vp.totalAmount,
        paidAmount: paidAmt,
        dueAmount: dueAmt,
        paymentStatus: vp.paymentStatus,
        vendorPayable: vp,
      });
    }

    return rows.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [rawPurchases, rawPayables, vendors]);

  const unpaidCount = accountingSummary?.unpaidCount ?? combinedBills.filter(p => p.paymentStatus === 'unpaid').length;
  const partialCount = accountingSummary?.partialCount ?? combinedBills.filter(p => p.paymentStatus === 'partial').length;
  const paidCount = accountingSummary?.paidCount ?? combinedBills.filter(p => p.paymentStatus === 'paid').length;

  // Vendor Outstandings Summary (using live all-time accountingSummary when available)
  const vendorSummaries = useMemo(() => {
    if (accountingSummary?.vendors && accountingSummary.vendors.length > 0) {
      return accountingSummary.vendors.map((v) => ({
        vendorId: v.vendorId,
        vendorName: v.vendorName,
        vendorPhone: v.vendorPhone,
        totalInvoiced: v.totalDebit ?? v.totalPurchased,
        totalPaid: v.totalPaid,
        totalAdvance: v.totalAdvance || 0,
        totalDue: v.totalDue,
        netBalance: v.netBalance ?? v.totalDue,
        billsCount: (v.invoiceCount || 0) + (v.payableCount || 0),
        dueBillsCount: v.unpaidCount || 0,
      }));
    }

    const map = new Map<string, {
      vendorId: string;
      vendorName: string;
      vendorPhone?: string;
      totalInvoiced: number;
      totalPaid: number;
      totalAdvance: number;
      totalDue: number;
      netBalance: number;
      billsCount: number;
      dueBillsCount: number;
    }>();

    for (const row of combinedBills) {
      const existing = map.get(row.vendorId) || {
        vendorId: row.vendorId,
        vendorName: row.vendorName,
        vendorPhone: undefined,
        totalInvoiced: 0,
        totalPaid: 0,
        totalAdvance: 0,
        totalDue: 0,
        netBalance: 0,
        billsCount: 0,
        dueBillsCount: 0,
      };
      existing.totalInvoiced += row.totalAmount;
      existing.totalPaid += row.paidAmount;
      existing.totalDue += row.dueAmount;
      existing.netBalance += row.dueAmount;
      existing.billsCount += 1;
      if (row.dueAmount > 0) existing.dueBillsCount += 1;
      map.set(row.vendorId, existing);
    }

    return Array.from(map.values()).sort((a, b) => b.totalDue - a.totalDue);
  }, [accountingSummary, combinedBills]);

  // Fetch Unified Payable Ledger Statement (All Vendors OR Selected Vendor)
  const { data: ledgerRes, isLoading: isLedgerLoading } = useQuery({
    queryKey: ['payable-ledger', ledgerVendorId, ledgerEntryType, ledgerSearch, params],
    queryFn: () =>
      stockPurchasesApi.getPayableLedger({
        accountId: accountParam,
        vendorId: ledgerVendorId || 'all',
        entryType: ledgerEntryType,
        search: ledgerSearch.trim() || undefined,
        startDate: dateRange.startDate,
        endDate: dateRange.endDate,
      }),
    enabled: activeTab === 'ledger',
  });

  // Popup single-vendor Ledger query
  const { data: popupLedgerRes, isLoading: isPopupLedgerLoading } = useQuery({
    queryKey: ['vendor-ledger', popupLedgerVendorId, accountParam],
    queryFn: () =>
      stockPurchasesApi.getVendorLedger(popupLedgerVendorId, {
        accountId: accountParam,
      }),
    enabled: Boolean(popupLedgerVendorId) && isLedgerModalOpen,
  });

  const ledgerData = ledgerRes?.data?.data;
  const popupLedgerData = popupLedgerRes?.data?.data;

  // Filter unified bills by kind, search, payment status, and vendor
  const filteredBills = useMemo(() => {
    return combinedBills.filter(b => {
      if (billKindFilter !== 'all' && b.kind !== billKindFilter) return false;

      const s = search.toLowerCase().trim();
      const matchesSearch =
        !s ||
        b.vendorName.toLowerCase().includes(s) ||
        (b.invoiceNumber || '').toLowerCase().includes(s) ||
        (b.description || '').toLowerCase().includes(s) ||
        (b.categoryOrQtyLabel || '').toLowerCase().includes(s);

      let matchesPayment = true;
      if (paymentFilter === 'paid') matchesPayment = b.paymentStatus === 'paid';
      else if (paymentFilter === 'partial') matchesPayment = b.paymentStatus === 'partial';
      else if (paymentFilter === 'unpaid') matchesPayment = b.paymentStatus === 'unpaid';
      else if (paymentFilter === 'due') matchesPayment = b.dueAmount > 0;

      const matchesVendor = selectedVendorFilter === 'all' || b.vendorId === selectedVendorFilter;

      return matchesSearch && matchesPayment && matchesVendor;
    });
  }, [combinedBills, billKindFilter, search, paymentFilter, selectedVendorFilter]);

  const paginatedBills = useMemo(() => {
    return filteredBills.slice((page - 1) * pageSize, page * pageSize);
  }, [filteredBills, page, pageSize]);

  const { register, handleSubmit, watch, reset, setValue, formState: { errors } } = useForm<FormData>({
    defaultValues: {
      businessAccount: activeAccountId !== 'all' ? activeAccountId : accounts[0]?._id || '',
      purchaseDate: new Date().toISOString().split('T')[0],
      paymentStatus: 'paid',
      totalQuantity: 1,
      purchasePricePerUnit: 0,
      discount: 0,
      additionalCosts: 0,
      taxAmount: 0,
      notes: '',
      vendorInvoiceNumber: '',
    },
  });

  const qty = watch('totalQuantity') || 0;
  const unitPrice = watch('purchasePricePerUnit') || 0;
  const disc = watch('discount') || 0;
  const addCosts = watch('additionalCosts') || 0;
  const tax = watch('taxAmount') || 0;
  const itemsSubtotal = Math.round(qty * unitPrice * 100) / 100;
  const total = Math.max(0, itemsSubtotal - disc + addCosts + tax);

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['stock-purchases'] });
    qc.invalidateQueries({ queryKey: ['vendor-payables'] });
    qc.invalidateQueries({ queryKey: ['vendor-payments'] });
    qc.invalidateQueries({ queryKey: ['payable-ledger'] });
    qc.invalidateQueries({ queryKey: ['vendor-ledger'] });
    qc.invalidateQueries({ queryKey: ['accounting-summary'] });
    qc.invalidateQueries({ queryKey: ['next-invoice-number'] });
    qc.invalidateQueries({ queryKey: ['inventory'] });
    qc.invalidateQueries({ queryKey: ['products'] });
    qc.invalidateQueries({ queryKey: ['expenses'] });
    qc.invalidateQueries({ queryKey: ['partners'] });
    qc.invalidateQueries({ queryKey: ['partner-balance'] });
    qc.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const isSubmittingRef = useRef(false);

  const createMut = useMutation({
    mutationFn: (d: Partial<StockPurchase>) => stockPurchasesApi.create(d),
    onSuccess: () => {
      invalidateAll();
      toast.success('Stock purchase recorded successfully!');
      setIsModalOpen(false);
      reset();
    },
    onError: (e: unknown) => toast.error((e as { response?: { data?: { message?: string } } })?.response?.data?.message || 'Error recording purchase'),
    onSettled: () => {
      isSubmittingRef.current = false;
    },
  });

  const updateMut = useMutation({
    mutationFn: ({ id, d }: { id: string; d: Partial<StockPurchase> }) => stockPurchasesApi.update(id, d),
    onSuccess: () => {
      invalidateAll();
      toast.success('Stock purchase updated successfully!');
      setIsModalOpen(false);
      setEditingPurchase(null);
      reset();
    },
    onError: (e: unknown) => toast.error((e as { response?: { data?: { message?: string } } })?.response?.data?.message || 'Error updating purchase'),
    onSettled: () => {
      isSubmittingRef.current = false;
    },
  });

  const isSubmitting = createMut.isPending || updateMut.isPending;

  const deleteMut = useMutation({
    mutationFn: (id: string) => stockPurchasesApi.delete(id),
    onSuccess: () => {
      invalidateAll();
      toast.success('Purchase deleted and inventory stock restored');
      setDeleteId(null);
    },
    onError: (e: unknown) => toast.error((e as { response?: { data?: { message?: string } } })?.response?.data?.message || 'Error deleting purchase'),
  });

  const deletePayableMut = useMutation({
    mutationFn: (id: string) => stockPurchasesApi.deletePayable(id),
    onSuccess: () => {
      invalidateAll();
      toast.success('Payable entry deleted');
      setDeletePayableId(null);
    },
    onError: (e: unknown) => toast.error((e as { response?: { data?: { message?: string } } })?.response?.data?.message || 'Error deleting payable'),
  });

  // Single Bill / Invoice Record Payment Mutation (Stock Purchase or General Payable)
  const recordPaymentMut = useMutation({
    mutationFn: ({ kind, id, data }: { kind: 'stock' | 'payable'; id: string; data: any }) =>
      kind === 'payable'
        ? stockPurchasesApi.recordPayablePayment(id, data)
        : stockPurchasesApi.recordPayment(id, data),
    onSuccess: (res: any) => {
      invalidateAll();
      if (activeViewingPurchase && res?.data?.data && payingBill?.kind === 'stock') {
        setViewingPurchase(res.data.data);
      }
      setPayingBill(null);
      toast.success('Payment recorded successfully!');
    },
    onError: (e: unknown) => {
      toast.error((e as { response?: { data?: { message?: string } } })?.response?.data?.message || 'Error recording payment');
    },
  });

  // Delete single sub-payment inside an invoice modal
  const deletePaymentMut = useMutation({
    mutationFn: ({ purchaseId, paymentId }: { purchaseId: string; paymentId: string }) =>
      stockPurchasesApi.deletePayment(purchaseId, paymentId),
    onSuccess: (res) => {
      invalidateAll();
      if (activeViewingPurchase && res?.data?.data) {
        setViewingPurchase(res.data.data);
      }
      setDeletePaymentTarget(null);
      toast.success('Payment entry deleted and balance restored');
    },
    onError: (e: unknown) => {
      toast.error((e as { response?: { data?: { message?: string } } })?.response?.data?.message || 'Error deleting payment');
    },
  });

  // Delete consolidated VendorPayment batch
  const deleteUnifiedPaymentMut = useMutation({
    mutationFn: async (target: VendorPaymentRecord): Promise<void> => {
      if (target.source === 'vendor_payment') {
        await stockPurchasesApi.deleteVendorPayment(target._id);
        return;
      }
      if (target.purchaseId && target.embeddedPaymentId) {
        await stockPurchasesApi.deletePayment(target.purchaseId, target.embeddedPaymentId);
        return;
      }
      throw new Error('Cannot delete direct bill mark');
    },
    onSuccess: () => {
      invalidateAll();
      setDeleteUnifiedPaymentTarget(null);
      toast.success('Payment reversed & bill due balances restored');
    },
    onError: (e: unknown) => {
      toast.error((e as { response?: { data?: { message?: string } } })?.response?.data?.message || 'Failed to delete payment');
    },
  });

  const onSubmit = (d: FormData) => {
    if (isSubmittingRef.current || createMut.isPending || updateMut.isPending) return;

    if (!d.totalQuantity || d.totalQuantity <= 0) {
      toast.error('Please enter a valid total quantity');
      return;
    }

    const resolvedAcc = activeAccountId !== 'all' ? activeAccountId : d.businessAccount || accounts[0]?._id;
    if (!resolvedAcc) {
      toast.error('Please select a Business Account (GSTIN)');
      return;
    }

    isSubmittingRef.current = true;

    const subtotal = d.totalQuantity * (d.purchasePricePerUnit || 0);
    const calculatedTotal = Math.max(0, subtotal - (d.discount || 0) + (d.additionalCosts || 0) + (d.taxAmount || 0));

    const payload = {
      purchaseDate: d.purchaseDate,
      vendor: d.vendor,
      vendorInvoiceNumber: d.vendorInvoiceNumber || '',
      totalQuantity: d.totalQuantity,
      purchasePricePerUnit: rupeesToPaise(d.purchasePricePerUnit),
      discount: rupeesToPaise(d.discount || 0),
      additionalCosts: rupeesToPaise(d.additionalCosts || 0),
      taxAmount: rupeesToPaise(d.taxAmount || 0),
      totalAmount: rupeesToPaise(calculatedTotal),
      paymentStatus: d.paymentStatus,
      notes: d.notes || '',
      businessAccount: resolvedAcc,
    };

    if (editingPurchase) updateMut.mutate({ id: editingPurchase._id, d: payload });
    else createMut.mutate(payload);
  };

  const openEdit = (p: StockPurchase) => {
    setEditingPurchase(p);
    const parsedQty = p.totalQuantity || (Array.isArray(p.items) ? p.items.reduce((s, it) => s + (it.quantityPurchased || 0), 0) : 1);
    const parsedUnitPrice = p.purchasePricePerUnit !== undefined && p.purchasePricePerUnit > 0
      ? paiseToRupees(p.purchasePricePerUnit)
      : (parsedQty > 0 ? paiseToRupees(Math.round(p.totalAmount / parsedQty)) : 0);

    const rawAcc = p.businessAccount;
    const accStr = typeof rawAcc === 'object' && rawAcc ? (rawAcc as any)._id : String(rawAcc || '');

    reset({
      businessAccount: accStr,
      purchaseDate: p.purchaseDate.split('T')[0],
      vendor: typeof p.vendor === 'string' ? p.vendor : (p.vendor as Vendor)._id,
      vendorInvoiceNumber: p.vendorInvoiceNumber || '',
      totalQuantity: parsedQty,
      purchasePricePerUnit: parsedUnitPrice,
      discount: paiseToRupees(p.discount || 0),
      additionalCosts: paiseToRupees(p.additionalCosts || 0),
      taxAmount: paiseToRupees(p.taxAmount || 0),
      paymentStatus: p.paymentStatus,
      notes: p.notes || '',
    });
    setIsModalOpen(true);
  };

  const openAdd = async () => {
    setEditingPurchase(null);
    let autoInvoice = nextSequenceNumber;
    try {
      const res = await stockPurchasesApi.getNextInvoiceNumber({
        accountId: accountParam,
      });
      if (res?.data?.data?.nextInvoiceNumber) {
        autoInvoice = res.data.data.nextInvoiceNumber;
      }
    } catch {
      // keep fallback
    }

    reset({
      businessAccount: activeAccountId !== 'all' ? activeAccountId : accounts[0]?._id || '',
      purchaseDate: new Date().toISOString().split('T')[0],
      vendor: selectedVendorFilter !== 'all' ? selectedVendorFilter : vendors[0]?._id || '',
      paymentStatus: 'unpaid',
      totalQuantity: 1,
      purchasePricePerUnit: 0,
      discount: 0,
      additionalCosts: 0,
      taxAmount: 0,
      notes: '',
      vendorInvoiceNumber: autoInvoice,
    });
    setIsModalOpen(true);
  };

  const openRecordBillPayment = (row: PayableBillSummaryRow) => {
    setPayingBill({
      kind: row.kind,
      _id: row._id,
      label: row.kind === 'stock'
        ? `Invoice #${row.invoiceNumber || row._id.slice(-6)}`
        : `${row.categoryOrQtyLabel}${row.invoiceNumber ? ` #${row.invoiceNumber}` : ''}`,
      vendorName: row.vendorName,
      date: row.date,
      totalAmount: row.totalAmount,
      paidAmount: row.paidAmount,
      dueAmount: row.dueAmount,
    });
    setPaymentAmount(paiseToRupees(row.dueAmount));
    setPaymentDate(new Date().toISOString().split('T')[0]);
    setPaymentPaidBy('business');
    setPaidByPartner('');
    setPaymentMode('upi');
    setReferenceNumber('');
    setPaymentNotes('');
  };

  const openPayVendor = (v?: { vendorId: string }) => {
    setVendorPayModalTarget(
      v?.vendorId || (selectedVendorFilter !== 'all' ? selectedVendorFilter : undefined)
    );
    setIsVendorPaymentModalOpen(true);
  };

  const openLedgerPopupForVendor = (vId: string) => {
    setPopupLedgerVendorId(vId);
    setIsLedgerModalOpen(true);
  };

  const handleConfirmBillPayment = () => {
    if (!payingBill) return;
    const maxDueRupees = paiseToRupees(payingBill.dueAmount);

    if (!paymentAmount || paymentAmount <= 0) {
      toast.error('Please enter a valid payment amount greater than ₹0');
      return;
    }
    if (paymentAmount > maxDueRupees) {
      toast.error(`Payment amount cannot exceed remaining due of ${formatCurrency(payingBill.dueAmount)}`);
      return;
    }
    if (paymentPaidBy === 'partner' && !paidByPartner) {
      toast.error('Please select which partner / person paid for this bill');
      return;
    }

    recordPaymentMut.mutate({
      kind: payingBill.kind,
      id: payingBill._id,
      data: {
        amount: rupeesToPaise(paymentAmount),
        paymentDate,
        paidBy: paymentPaidBy,
        paymentMode,
        paidByPartner: paymentPaidBy === 'partner' ? paidByPartner : undefined,
        referenceNumber: referenceNumber.trim() || undefined,
        notes: paymentNotes.trim() || undefined,
      },
    });
  };

  const handleExportPaymentsCsv = () => {
    const list = vendorPaymentsRes?.payments || [];
    if (list.length === 0) {
      toast.error('No payment entries available to export');
      return;
    }
    const headers = ['Date', 'Voucher #', 'Vendor', 'Amount Paid (INR)', 'Paid By', 'Mode', 'UTR / Reference', 'Applied To Bills', 'Notes'];
    const rows = list.map((p) => {
      const payer = p.paidBy === 'partner' && p.paidByPartner?.name ? `Partner: ${p.paidByPartner.name}` : 'Business Account';
      const allocs = (p.allocations || []).map((a) => `#${a.invoiceNumber || a.targetId.slice(-4)} (₹${(a.amount / 100).toFixed(2)})`).join('; ');
      const appliedStr = p.unallocatedAmount > 0 ? `${allocs ? allocs + '; ' : ''}Advance ₹${(p.unallocatedAmount / 100).toFixed(2)}` : allocs;
      return [
        p.paymentDate.split('T')[0],
        p.paymentNumber || '',
        p.vendor?.name || 'Vendor',
        (p.amount / 100).toFixed(2),
        payer,
        p.paymentMode.toUpperCase(),
        p.referenceNumber || '',
        appliedStr,
        p.notes || '',
      ]
        .map((val) => `"${String(val).replace(/"/g, '""')}"`)
        .join(',');
    });
    const blob = new Blob([[headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vendor_payments_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Vendor payments CSV downloaded!');
  };

  const handleExportLedgerCsv = () => {
    if (!ledgerData || !ledgerData.entries.length) {
      toast.error('No ledger entries to export');
      return;
    }
    const headers = ['Date', 'Vendor', 'Type', 'Voucher / Inv #', 'Particulars', 'Paid By', 'Debit (INR)', 'Credit (INR)', 'Running Balance (INR)'];
    const rows = ledgerData.entries.map((e) => {
      const pName =
        e.type === 'debit'
          ? ''
          : e.paidBy === 'partner' && e.paidByPartner
          ? (typeof e.paidByPartner === 'object' ? (e.paidByPartner as Partner).name : 'Partner')
          : 'Business Account';
      return [
        e.date.split('T')[0],
        e.vendorName || ledgerData.vendor.name,
        e.type.toUpperCase(),
        e.invoiceNumber || e.paymentNumber || '',
        e.description,
        pName,
        e.debit > 0 ? (e.debit / 100).toFixed(2) : '0.00',
        e.credit > 0 ? (e.credit / 100).toFixed(2) : '0.00',
        (e.runningBalance / 100).toFixed(2),
      ]
        .map((val) => `"${String(val).replace(/"/g, '""')}"`)
        .join(',');
    });
    const blob = new Blob([[headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `payable_ledger_${ledgerVendorId}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Payable ledger CSV downloaded!');
  };

  const switchTab = (next: 'invoices' | 'payments' | 'ledger') => {
    setActiveTab(next);
    setSearchParams((prev) => {
      const nextParams = new URLSearchParams(prev);
      nextParams.set('tab', next);
      return nextParams;
    });
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight flex items-center gap-2 flex-wrap">
            Stock Purchases &amp; Vendor Ledger
            <span className="text-xs px-2.5 py-0.5 rounded-full font-semibold bg-primary-50 text-primary-700 border border-primary-200">
              Accounts Payable
            </span>
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Track purchase &amp; payable bills (Debits), record date-wise vendor payments (e.g. ₹10,000 Credits), and view unified Khaata ledgers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* View Tab Switcher: Bills / Payments Made / Payable Ledger */}
          <div className="bg-gray-100 p-1 rounded-xl flex items-center border border-gray-200 shrink-0 overflow-x-auto">
            <button
              onClick={() => switchTab('invoices')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                activeTab === 'invoices'
                  ? 'bg-white text-gray-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <FileText className="w-3.5 h-3.5" /> Bills &amp; Payables
            </button>
            <button
              onClick={() => switchTab('payments')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                activeTab === 'payments'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Wallet className="w-3.5 h-3.5" /> Payments Made
            </button>
            <button
              onClick={() => switchTab('ledger')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                activeTab === 'ledger'
                  ? 'bg-white text-gray-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" /> Payable Ledger (Khaata)
            </button>
          </div>

          <button
            type="button"
            onClick={() => openPayVendor()}
            className="btn-primary bg-emerald-600 hover:bg-emerald-700 shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm shadow-sm cursor-pointer"
          >
            <CreditCard className="w-4 h-4" /> + Add Payment
          </button>

          <button
            type="button"
            onClick={() => {
              setEditingPayable(null);
              setIsPayableModalOpen(true);
            }}
            className="px-3 py-2 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
            title="Add non-stock supplier payable (Boxes, Stickers, Bottles, Opening Due)"
          >
            <Receipt className="w-4 h-4" /> + Add Payable
          </button>

          <button
            onClick={openAdd}
            className="btn-primary shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm shadow-sm hover:shadow cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Add Bill
            {nextSequenceNumber && (
              <span className="hidden sm:inline-flex items-center px-2 py-0.5 text-xs font-mono font-bold bg-white/20 rounded">
                #{nextSequenceNumber}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Accounting KPI Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {/* Total Invoiced / Payable (Debits) */}
        <div className="card p-4 flex items-center gap-3.5 border-l-4 border-l-blue-500">
          <div className="w-10 h-10 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
            <Receipt className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Total Invoiced</p>
              <span className="text-[10px] font-bold px-1.5 py-0.2 bg-blue-100 text-blue-700 rounded">DEBIT</span>
            </div>
            <p className="text-xl font-bold text-gray-900 mt-0.5">{formatCurrency(totalInvoiced)}</p>
            <p className="text-[11px] text-gray-400 mt-0.5">
              {accountingSummary?.totalPurchases ?? rawPurchases.length} stock · {accountingSummary?.totalPayablesCount ?? rawPayables.length} other · {totalUnits.toLocaleString()}u
            </p>
          </div>
        </div>

        {/* Total Paid (Credits) */}
        <div className="card p-4 flex items-center gap-3.5 border-l-4 border-l-emerald-500">
          <div className="w-10 h-10 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Total Paid</p>
              <span className="text-[10px] font-bold px-1.5 py-0.2 bg-emerald-100 text-emerald-700 rounded">CREDIT</span>
            </div>
            <p className="text-xl font-bold text-emerald-700 mt-0.5">{formatCurrency(totalPaid)}</p>
            <p className="text-[11px] text-emerald-600 font-medium mt-0.5">
              {paidCount} paid · {partialCount} partial
              {(accountingSummary?.totalAdvanceCredit || 0) > 0 && ` · Adv ${formatCurrency(accountingSummary?.totalAdvanceCredit || 0)}`}
            </p>
          </div>
        </div>

        {/* Total Due / Outstanding Balance */}
        <div className={`card p-4 flex items-center gap-3.5 border-l-4 ${totalDue > 0 ? 'border-l-rose-500 bg-rose-50/20' : 'border-l-gray-300'}`}>
          <div className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${totalDue > 0 ? 'bg-rose-100 text-rose-600' : 'bg-gray-100 text-gray-400'}`}>
            <AlertCircle className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Total Due (Payable)</p>
              <span className="text-[10px] font-bold px-1.5 py-0.2 bg-rose-100 text-rose-700 rounded">BALANCE</span>
            </div>
            <p className={`text-xl font-bold mt-0.5 ${totalDue > 0 ? 'text-rose-600' : 'text-gray-900'}`}>
              {formatCurrency(totalDue)}
            </p>
            <p className="text-[11px] text-rose-600 font-medium mt-0.5">
              {unpaidCount + partialCount} bills outstanding
            </p>
          </div>
        </div>

        {/* Vendors with Due */}
        <div className="card p-4 flex items-center gap-3.5 border-l-4 border-l-indigo-500">
          <div className="w-10 h-10 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
            <Building2 className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Vendors with Due</p>
            <p className="text-xl font-bold text-gray-900 mt-0.5">
              {vendorSummaries.filter(v => v.totalDue > 0).length} <span className="text-xs font-normal text-gray-500">/ {vendorSummaries.length} vendors</span>
            </p>
            <p className="text-[11px] text-indigo-600 font-medium mt-0.5">
              {vendorSummaries.filter(v => v.totalDue > 0).length > 0 ? 'Pay lump-sum below' : 'All supplier dues cleared'}
            </p>
          </div>
        </div>
      </div>

      {/* Vendor Outstandings & Quick Ledger / Pay Actions */}
      {vendorSummaries.length > 0 && (
        <div className="card p-3.5 bg-gradient-to-r from-gray-50 to-amber-50/40 border border-amber-200/70">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <span className="flex h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
              <span className="text-xs font-bold text-gray-700 uppercase tracking-wider">
                Vendor Outstanding Accounts (Pay / Ledger):
              </span>
            </div>
            {selectedVendorFilter !== 'all' && (
              <button
                onClick={() => { setSelectedVendorFilter('all'); setPage(1); }}
                className="text-xs text-primary-600 hover:text-primary-800 font-medium flex items-center gap-1 self-start sm:self-auto"
              >
                <X className="w-3.5 h-3.5" /> Clear vendor filter
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-2.5 mt-2.5">
            {vendorSummaries.map(v => {
              const isSelected = selectedVendorFilter === v.vendorId;
              const hasDue = v.totalDue > 0;
              const hasAdv = v.netBalance < 0;
              return (
                <div
                  key={v.vendorId}
                  className={`px-3 py-2 rounded-xl text-xs font-medium border transition-all flex items-center gap-2.5 bg-white shadow-2xs ${
                    hasDue ? 'border-amber-300 hover:border-amber-400' : 'border-gray-200'
                  }`}
                >
                  <button
                    onClick={() => {
                      setSelectedVendorFilter(isSelected ? 'all' : v.vendorId);
                      setPage(1);
                    }}
                    className="flex items-center gap-1.5 hover:underline text-left cursor-pointer"
                    title="Click to filter bills by this vendor"
                  >
                    <span className="font-bold text-gray-900">{v.vendorName}</span>
                    {hasDue ? (
                      <span className="px-2 py-0.5 rounded-full font-bold bg-rose-100 text-rose-700 text-[11px]">
                        Due: {formatCurrency(v.totalDue)}
                      </span>
                    ) : hasAdv ? (
                      <span className="px-2 py-0.5 rounded-full font-bold bg-indigo-100 text-indigo-700 text-[11px]">
                        Adv Credit: {formatCurrency(Math.abs(v.netBalance))}
                      </span>
                    ) : (
                      <span className="px-1.5 py-0.5 rounded-full font-medium bg-emerald-100 text-emerald-700 text-[10px]">
                        All Settled
                      </span>
                    )}
                    <span className="text-[10px] text-gray-400 font-mono">({v.billsCount} bills)</span>
                  </button>

                  <div className="flex items-center gap-1 pl-1 border-l border-gray-200">
                    {/* View Ledger Button */}
                    <button
                      onClick={() => openLedgerPopupForVendor(v.vendorId)}
                      className="p-1 px-1.5 rounded-md text-[11px] font-semibold text-primary-700 hover:bg-primary-50 transition-colors flex items-center gap-1 border border-primary-200 cursor-pointer"
                      title="Open full Ledger statement (Debit / Credit / Balance)"
                    >
                      <BookOpen className="w-3 h-3 text-primary-600" /> Ledger
                    </button>

                    {/* Pay Vendor Button */}
                    <button
                      onClick={() => openPayVendor({ vendorId: v.vendorId })}
                      className={`p-1 px-2 rounded-md text-[11px] font-bold transition-colors flex items-center gap-1 border cursor-pointer ${
                        hasDue
                          ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border-emerald-300'
                          : 'text-gray-600 bg-gray-50 hover:bg-gray-100 border-gray-200'
                      }`}
                      title={hasDue ? `Pay against due of ${formatCurrency(v.totalDue)}` : 'Record advance payment to vendor'}
                    >
                      <CreditCard className="w-3 h-3" /> {hasDue ? 'Pay Due' : 'Pay Adv'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* VIEW TAB 1: UNIFIED BILLS & PAYABLES TABLE */}
      {activeTab === 'invoices' && (
        <div className="space-y-4">
          {/* Filter and Date Bar */}
          <div className="card p-4 space-y-3">
            <div className="flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
              <div className="flex flex-1 flex-col sm:flex-row gap-2.5 flex-wrap">
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                  <input
                    type="text"
                    placeholder="Search vendor, bill #, category..."
                    value={search}
                    onChange={e => { setSearch(e.target.value); setPage(1); }}
                    className="input pl-9"
                  />
                </div>

                <select
                  value={billKindFilter}
                  onChange={e => { setBillKindFilter(e.target.value as 'all' | 'stock' | 'payable'); setPage(1); }}
                  className="select sm:w-40"
                >
                  <option value="all">All Bill Types ({combinedBills.length})</option>
                  <option value="stock">Stock Bills ({rawPurchases.length})</option>
                  <option value="payable">Other Payables ({rawPayables.length})</option>
                </select>

                <select
                  value={paymentFilter}
                  onChange={e => { setPaymentFilter(e.target.value); setPage(1); }}
                  className="select sm:w-44"
                >
                  <option value="all">All Payment Status</option>
                  <option value="due">⚠️ Has Balance Due ({unpaidCount + partialCount})</option>
                  <option value="unpaid">Unpaid ({unpaidCount})</option>
                  <option value="partial">Partial ({partialCount})</option>
                  <option value="paid">Fully Paid ({paidCount})</option>
                </select>

                <select
                  value={selectedVendorFilter}
                  onChange={e => { setSelectedVendorFilter(e.target.value); setPage(1); }}
                  className="select sm:w-44"
                >
                  <option value="all">All Vendors ({vendors.length})</option>
                  {vendors.map(v => (
                    <option key={v._id} value={v._id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="shrink-0">
                <DateRangePicker value={dateRange} onChange={r => { setDateRange(r); setPage(1); }} />
              </div>
            </div>

            {filteredBills.length > 0 && (
              <TableSummaryStatus
                page={page}
                total={filteredBills.length}
                pageSize={pageSize}
                itemName="bills"
              />
            )}
          </div>

          {/* Unified Bills & Payables Table */}
          <div className="card overflow-hidden">
            {isLoading || isPayablesLoading ? (
              <LoadingSpinner />
            ) : filteredBills.length === 0 ? (
              <EmptyState
                title="No bills or payables found"
                description="Add a stock purchase bill or general supplier payable entry to track accounts payable."
                icon={<TruckIcon className="w-12 h-12 text-gray-400" />}
                action={
                  <div className="flex gap-2 mt-3 justify-center">
                    <button onClick={openAdd} className="btn-primary">
                      <Plus className="w-4 h-4 mr-1" /> Add Stock Bill
                    </button>
                    <button
                      onClick={() => { setEditingPayable(null); setIsPayableModalOpen(true); }}
                      className="btn-secondary"
                    >
                      <Receipt className="w-4 h-4 mr-1" /> Add Payable
                    </button>
                  </div>
                }
              />
            ) : (
              <>
                <div className="table-container">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Vendor (Khaata)</th>
                        <th className="hidden sm:table-cell">Bill / Invoice #</th>
                        <th>Qty / Category</th>
                        <th className="hidden md:table-cell text-right">Rate / Particulars</th>
                        <th className="text-right">Bill Total (Dr)</th>
                        <th className="text-right">Paid (Cr)</th>
                        <th className="text-right">Due Balance</th>
                        <th className="text-center">Status</th>
                        <th className="text-right pr-3">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paginatedBills.map(row => {
                        const hasDue = row.dueAmount > 0;
                        const isStock = row.kind === 'stock';

                        return (
                          <tr key={`${row.kind}-${row._id}`} className="transition-colors hover:bg-gray-50/80">
                            <td className="whitespace-nowrap font-medium text-gray-900 align-middle text-[11px] sm:text-xs">
                              <div className="flex items-center gap-1">
                                <Calendar className="w-3 h-3 text-gray-400 sm:inline hidden" />
                                <span>{formatDate(row.date)}</span>
                              </div>
                            </td>

                            <td className="align-middle">
                              <div className="flex items-center gap-1.5">
                                <span className="font-semibold text-gray-900 text-xs truncate max-w-[130px] sm:max-w-none">
                                  {row.vendorName}
                                </span>
                                {row.vendorId && (
                                  <button
                                    onClick={() => openLedgerPopupForVendor(row.vendorId)}
                                    className="text-[10px] text-primary-600 hover:text-primary-800 p-0.5 rounded hover:bg-primary-50 transition-colors cursor-pointer"
                                    title="View Vendor Accounting Ledger"
                                  >
                                    <BookOpen className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                              <div className="sm:hidden font-mono text-[10px] text-gray-400">
                                {row.invoiceNumber ? `#${row.invoiceNumber}` : ''}
                              </div>
                            </td>

                            <td className="hidden sm:table-cell align-middle font-mono text-xs">
                              {row.invoiceNumber ? (
                                <span className="inline-block px-2 py-0.5 bg-gray-100 rounded text-gray-700 font-semibold">
                                  #{row.invoiceNumber}
                                </span>
                              ) : (
                                <span className="text-gray-400">—</span>
                              )}
                            </td>

                            <td className="align-middle">
                              {isStock ? (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-primary-50 text-primary-700 border border-primary-200">
                                  {row.categoryOrQtyLabel}
                                </span>
                              ) : (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                  {row.categoryOrQtyLabel}
                                </span>
                              )}
                            </td>

                            <td className="hidden md:table-cell text-right align-middle font-medium text-gray-700 text-xs">
                              {isStock && row.unitPricePaise !== undefined ? (
                                formatCurrency(row.unitPricePaise)
                              ) : (
                                <span className="text-gray-600 truncate max-w-[180px] inline-block" title={row.description}>
                                  {row.description}
                                </span>
                              )}
                            </td>

                            <td className="text-right align-middle font-bold text-gray-900 text-xs sm:text-sm">
                              {formatCurrency(row.totalAmount)}
                            </td>

                            <td className="text-right align-middle font-semibold text-emerald-700 text-xs sm:text-sm">
                              {formatCurrency(row.paidAmount)}
                            </td>

                            <td className="text-right align-middle font-bold text-xs sm:text-sm">
                              {hasDue ? (
                                <span className="text-rose-600 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                                  {formatCurrency(row.dueAmount)}
                                </span>
                              ) : (
                                <span className="text-emerald-600 text-xs font-medium flex items-center justify-end gap-1">
                                  <Check className="w-3.5 h-3.5" /> ₹0.00
                                </span>
                              )}
                            </td>

                            <td className="text-center align-middle">
                              <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] sm:text-xs font-semibold capitalize border ${paymentColors[row.paymentStatus] || 'bg-gray-100 text-gray-800'}`}>
                                {row.paymentStatus}
                              </span>
                            </td>

                            <td className="text-right pr-3 align-middle">
                              <div className="flex items-center justify-end gap-1">
                                {hasDue ? (
                                  <button
                                    onClick={() => openRecordBillPayment(row)}
                                    className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-300 text-xs font-semibold inline-flex items-center gap-1 transition-colors shadow-xs cursor-pointer"
                                    title="Record Payment against this bill"
                                  >
                                    <CreditCard className="w-3.5 h-3.5" /> Pay
                                  </button>
                                ) : (
                                  <button
                                    onClick={() => isStock && row.stockPurchase && setViewingPurchase(row.stockPurchase)}
                                    className="px-2 py-1 rounded-lg bg-gray-50 text-gray-400 hover:text-emerald-700 text-[11px] font-medium inline-flex items-center gap-1 transition-colors"
                                    title="Paid in full"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Paid
                                  </button>
                                )}

                                {isStock && row.stockPurchase ? (
                                  <>
                                    <button
                                      onClick={() => setViewingPurchase(row.stockPurchase!)}
                                      className="p-1.5 rounded-lg hover:bg-primary-50 text-gray-400 hover:text-primary-600 transition-colors cursor-pointer"
                                      title="View Invoice & Payment Ledger"
                                    >
                                      <Eye className="w-4 h-4" />
                                    </button>
                                    <button
                                      onClick={() => openEdit(row.stockPurchase!)}
                                      className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-700 transition-colors cursor-pointer"
                                      title="Edit Purchase"
                                    >
                                      <Edit2 className="w-4 h-4" />
                                    </button>
                                    <button
                                      onClick={() => setDeleteId(row._id)}
                                      className="p-1.5 rounded-lg hover:bg-red-50 text-gray-400 hover:text-red-600 transition-colors cursor-pointer"
                                      title="Delete Purchase"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      onClick={() => {
                                        if (row.vendorPayable) {
                                          setEditingPayable(row.vendorPayable);
                                          setIsPayableModalOpen(true);
                                        }
                                      }}
                                      className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-700 transition-colors cursor-pointer"
                                      title="Edit Payable Entry"
                                    >
                                      <Edit2 className="w-4 h-4" />
                                    </button>
                                    <button
                                      onClick={() => setDeletePayableId(row._id)}
                                      className="p-1.5 rounded-lg hover:bg-red-50 text-gray-400 hover:text-red-600 transition-colors cursor-pointer"
                                      title="Delete Payable Entry"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <Pagination
                  page={page}
                  total={filteredBills.length}
                  pageSize={pageSize}
                  pageSizeOptions={[10, 25, 50, 100]}
                  itemName="bills"
                  onPageChange={setPage}
                  onPageSizeChange={setPageSize}
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* VIEW TAB 2: DATE-WISE VENDOR PAYMENTS MADE */}
      {activeTab === 'payments' && (
        <div className="space-y-4">
          {/* Summary Banner */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="card p-4 border-l-4 border-l-emerald-500">
              <span className="text-xs text-gray-500 font-semibold uppercase">Total Paid in Period</span>
              <p className="text-xl font-bold text-emerald-700 mt-1">
                {formatCurrency(vendorPaymentsRes?.summary?.totalPaidAmount || 0)}
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">
                {vendorPaymentsRes?.summary?.paymentCount || 0} payment transactions
              </p>
            </div>
            <div className="card p-4 border-l-4 border-l-blue-500">
              <span className="text-xs text-gray-500 font-semibold uppercase">Paid by Business Account</span>
              <p className="text-xl font-bold text-blue-700 mt-1">
                {formatCurrency(vendorPaymentsRes?.summary?.businessPaidAmount || 0)}
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">Bank / Current Account / Cash</p>
            </div>
            <div className="card p-4 border-l-4 border-l-amber-500">
              <span className="text-xs text-gray-500 font-semibold uppercase">Paid by Partners (Out-of-Pocket)</span>
              <p className="text-xl font-bold text-amber-700 mt-1">
                {formatCurrency(vendorPaymentsRes?.summary?.partnerPaidAmount || 0)}
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">Auto-tracked in Partner Settlements</p>
            </div>
          </div>

          {/* Filter Toolbar */}
          <div className="card p-4 space-y-3">
            <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
              <div className="flex flex-1 flex-wrap gap-2.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                  <input
                    type="text"
                    placeholder="Search vendor, voucher, UTR, bill #..."
                    value={paySearch}
                    onChange={(e) => { setPaySearch(e.target.value); setPayPage(1); }}
                    className="input pl-9"
                  />
                </div>

                <select
                  value={payVendorFilter}
                  onChange={(e) => { setPayVendorFilter(e.target.value); setPayPage(1); }}
                  className="select sm:w-44"
                >
                  <option value="all">All Vendors</option>
                  {vendors.map((v) => (
                    <option key={v._id} value={v._id}>
                      {v.name}
                    </option>
                  ))}
                </select>

                <select
                  value={payPaidByFilter}
                  onChange={(e) => { setPayPaidByFilter(e.target.value); setPayPage(1); }}
                  className="select sm:w-36"
                >
                  <option value="all">All Sources</option>
                  <option value="business">Business Only</option>
                  <option value="partner">Partner Only</option>
                </select>

                <select
                  value={payModeFilter}
                  onChange={(e) => { setPayModeFilter(e.target.value); setPayPage(1); }}
                  className="select sm:w-36"
                >
                  <option value="all">All Modes</option>
                  <option value="upi">UPI</option>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="cash">Cash</option>
                  <option value="cheque">Cheque</option>
                </select>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <DateRangePicker value={dateRange} onChange={(r) => { setDateRange(r); setPayPage(1); }} />
                <button
                  type="button"
                  onClick={handleExportPaymentsCsv}
                  className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Export CSV
                </button>
              </div>
            </div>
          </div>

          {/* Date-wise Payments Table */}
          <div className="card overflow-hidden">
            {isPaymentsListLoading ? (
              <LoadingSpinner />
            ) : !vendorPaymentsRes || vendorPaymentsRes.payments.length === 0 ? (
              <EmptyState
                title="No vendor payments recorded yet"
                description="Click '+ Add Payment' to record a payment (e.g. ₹10,000 paid on a specific date to a vendor)."
                icon={<Wallet className="w-12 h-12 text-gray-400" />}
                action={
                  <button
                    onClick={() => openPayVendor()}
                    className="btn-primary bg-emerald-600 hover:bg-emerald-700 mt-3"
                  >
                    <Plus className="w-4 h-4 mr-1" /> Record First Vendor Payment
                  </button>
                }
              />
            ) : (
              <>
                <div className="table-container">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Payment Date</th>
                        <th>Voucher / Ref</th>
                        <th>Vendor</th>
                        <th>Paid By &amp; Mode</th>
                        <th>Payment Notes &amp; Details</th>
                        <th className="text-right">Amount Paid (Cr)</th>
                        <th className="text-right pr-3">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {vendorPaymentsRes.payments.map((pay) => {
                        const isPartner = pay.paidBy === 'partner' && Boolean(pay.paidByPartner?.name);
                        const hasAllocs = (pay.allocations || []).length > 0;
                        const isExpanded = Boolean(expandedAllocIds[pay._id]);
                        return (
                          <tr key={pay._id} className="hover:bg-emerald-50/20 transition-colors">
                            <td className="whitespace-nowrap font-semibold text-gray-900 text-xs">
                              <div className="flex items-center gap-1.5">
                                <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                                <span>{formatDate(pay.paymentDate)}</span>
                              </div>
                            </td>

                            <td className="font-mono text-xs">
                              <span className="font-semibold text-gray-800 block">
                                {pay.paymentNumber || '—'}
                              </span>
                              {pay.referenceNumber && (
                                <span className="text-[10px] text-gray-500">UTR: {pay.referenceNumber}</span>
                              )}
                            </td>

                            <td>
                              <span className="font-bold text-gray-900 text-xs block">
                                {pay.vendor?.name || 'Unknown Vendor'}
                              </span>
                              {pay.businessAccount?.name && (
                                <span className="text-[10px] text-gray-400">
                                  {pay.businessAccount.name}
                                </span>
                              )}
                            </td>

                            <td className="text-xs">
                              {isPartner ? (
                                <span className="font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 inline-flex items-center gap-1 text-[11px]">
                                  👤 {pay.paidByPartner?.name}
                                </span>
                              ) : (
                                <span className="font-semibold text-blue-800 bg-blue-50 px-2 py-0.5 rounded border border-blue-200 inline-flex items-center gap-1 text-[11px]">
                                  🏢 Business Account
                                </span>
                              )}
                              <span className="text-[10px] text-gray-400 block font-mono mt-0.5">
                                {pay.paymentMode ? pay.paymentMode.replace(/_/g, ' ').toUpperCase() : 'UPI'}
                              </span>
                            </td>

                            <td className="text-xs max-w-xs">
                              <span className="font-medium text-gray-800 block">
                                {pay.notes || 'Vendor Account Payment'}
                              </span>
                              <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                {pay.unallocatedAmount > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-[10px] font-bold text-indigo-700">
                                    Advance Credit: {formatCurrency(pay.unallocatedAmount)}
                                  </span>
                                )}
                                {hasAllocs && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedAllocIds((prev) => ({
                                        ...prev,
                                        [pay._id]: !prev[pay._id],
                                      }))
                                    }
                                    className="text-[10px] font-medium text-gray-500 hover:text-indigo-700 underline decoration-dotted cursor-pointer"
                                  >
                                    {isExpanded
                                      ? 'Hide adjustment'
                                      : `On-Account (${pay.allocations.length} ${pay.allocations.length === 1 ? 'bill' : 'bills'} adjusted)`}
                                  </button>
                                )}
                              </div>
                              {isExpanded && hasAllocs && (
                                <div className="flex flex-wrap gap-1 mt-1.5 pt-1 border-t border-gray-100">
                                  {pay.allocations.map((alloc, i) => (
                                    <span
                                      key={`${alloc.targetId}-${i}`}
                                      className="px-1.5 py-0.5 rounded bg-gray-100 border border-gray-200 text-[10px] font-mono text-gray-700"
                                    >
                                      #{alloc.invoiceNumber || alloc.targetId.slice(-4)} ({formatCurrency(alloc.amount)})
                                    </span>
                                  ))}
                                </div>
                              )}
                            </td>

                            <td className="text-right font-extrabold text-emerald-700 text-sm whitespace-nowrap">
                              {formatCurrency(pay.amount)}
                            </td>

                            <td className="text-right pr-3">
                              {pay.canDelete ? (
                                <button
                                  type="button"
                                  onClick={() => setDeleteUnifiedPaymentTarget(pay)}
                                  className="p-1.5 rounded-lg hover:bg-rose-50 text-gray-400 hover:text-rose-600 transition-colors cursor-pointer"
                                  title="Delete / reverse this payment"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              ) : (
                                <span className="text-[10px] text-gray-400 font-medium">Direct</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {vendorPaymentsRes.pagination.pages > 1 && (
                  <Pagination
                    page={payPage}
                    total={vendorPaymentsRes.pagination.total}
                    pageSize={20}
                    itemName="payments"
                    onPageChange={setPayPage}
                  />
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* VIEW TAB 3: UNIFIED PAYABLE LEDGER (ALL VENDORS OR SINGLE VENDOR KHAATA) */}
      {activeTab === 'ledger' && (
        <div className="space-y-4">
          {/* Vendor Selector & Filter Toolbar */}
          <div className="card p-4 space-y-3">
            <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <label className="text-xs font-bold text-gray-700 uppercase tracking-wider shrink-0 flex items-center gap-1.5">
                  <BookOpen className="w-4 h-4 text-primary-600" /> Khaata Scope:
                </label>
                <select
                  value={ledgerVendorId}
                  onChange={e => setLedgerVendorId(e.target.value)}
                  className="select font-semibold text-gray-900 max-w-xs"
                >
                  <option value="all">
                    🌐 All Vendors Combined (Net Due: {formatCurrency(totalDue)})
                  </option>
                  {vendors.map(v => {
                    const summary = vendorSummaries.find(vs => vs.vendorId === v._id);
                    const due = summary?.totalDue || 0;
                    const net = summary?.netBalance ?? due;
                    return (
                      <option key={v._id} value={v._id}>
                        {v.name}{' '}
                        {due > 0
                          ? `(Due: ${formatCurrency(due)})`
                          : net < 0
                          ? `(Adv: ${formatCurrency(Math.abs(net))})`
                          : '(All Settled)'}
                      </option>
                    );
                  })}
                </select>

                {/* Entry Type Chips */}
                <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-lg border border-gray-200">
                  {(
                    [
                      { id: 'all', label: 'All Entries' },
                      { id: 'debit', label: 'Debits (Bills)' },
                      { id: 'credit', label: 'Credits (Paid)' },
                    ] as const
                  ).map((chip) => (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => setLedgerEntryType(chip.id)}
                      className={`px-2.5 py-1 text-xs font-semibold rounded-md transition cursor-pointer ${
                        ledgerEntryType === chip.id
                          ? 'bg-white text-gray-900 shadow-2xs'
                          : 'text-gray-500 hover:text-gray-800'
                      }`}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-44 sm:w-52">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    placeholder="Filter ledger..."
                    value={ledgerSearch}
                    onChange={(e) => setLedgerSearch(e.target.value)}
                    className="input pl-8 text-xs py-1.5"
                  />
                </div>

                <button
                  type="button"
                  onClick={handleExportLedgerCsv}
                  className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Export CSV
                </button>

                <button
                  type="button"
                  onClick={() => openPayVendor(ledgerVendorId !== 'all' ? { vendorId: ledgerVendorId } : undefined)}
                  className="btn-primary bg-emerald-600 hover:bg-emerald-700 inline-flex items-center gap-1.5 text-xs px-3.5 py-1.5 shadow-sm cursor-pointer"
                >
                  <CreditCard className="w-3.5 h-3.5" /> Record Payment (Cr)
                </button>
              </div>
            </div>

            <div className="flex justify-end">
              <DateRangePicker value={dateRange} onChange={setDateRange} />
            </div>
          </div>

          {/* Ledger Financial Standing Card */}
          {ledgerData && (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="card p-4 bg-gray-50 border border-gray-200">
                <span className="text-xs text-gray-500 font-semibold uppercase block">Payable Account</span>
                <h3 className="text-base font-bold text-gray-900 mt-1">{ledgerData.vendor.name}</h3>
                <p className="text-xs text-gray-500 font-mono mt-0.5">
                  {ledgerData.vendor.phone || (ledgerVendorId === 'all' ? `${vendorSummaries.length} active vendor accounts` : 'No phone')}
                </p>
                {(ledgerData.openingBalance || 0) !== 0 && (
                  <p className="text-[11px] font-semibold text-indigo-700 mt-1">
                    Opening Bal: {formatCurrency(Math.abs(ledgerData.openingBalance || 0))}{' '}
                    {(ledgerData.openingBalance || 0) > 0 ? 'Dr' : 'Cr'}
                  </p>
                )}
              </div>

              <div className="card p-4 border-l-4 border-l-blue-500">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500 font-semibold uppercase">Period Debits (Dr)</span>
                  <span className="text-[10px] font-bold px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded">BILLS</span>
                </div>
                <p className="text-xl font-bold text-gray-900 mt-1.5">{formatCurrency(ledgerData.totalDebit)}</p>
                <p className="text-[11px] text-gray-400 mt-0.5">Stock purchases + other payables</p>
              </div>

              <div className="card p-4 border-l-4 border-l-emerald-500">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500 font-semibold uppercase">Period Credits (Cr)</span>
                  <span className="text-[10px] font-bold px-1.5 py-0.5 bg-emerald-100 text-emerald-700 rounded">PAYMENTS</span>
                </div>
                <p className="text-xl font-bold text-emerald-700 mt-1.5">{formatCurrency(ledgerData.totalCredit)}</p>
                <p className="text-[11px] text-emerald-600 font-medium mt-0.5">Total paid to vendors</p>
              </div>

              <div className={`card p-4 border-l-4 ${ledgerData.closingBalance > 0 ? 'border-l-rose-500 bg-rose-50/20' : 'border-l-emerald-500'}`}>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase text-rose-600">Net Closing Balance</span>
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${ledgerData.closingBalance > 0 ? 'bg-rose-100 text-rose-700' : ledgerData.closingBalance < 0 ? 'bg-indigo-100 text-indigo-700' : 'bg-emerald-100 text-emerald-700'}`}>
                    {ledgerData.closingBalance > 0 ? 'DR (PAYABLE)' : ledgerData.closingBalance < 0 ? 'CR (ADVANCE)' : 'SETTLED'}
                  </span>
                </div>
                <p className={`text-xl font-bold mt-1.5 ${ledgerData.closingBalance > 0 ? 'text-rose-600' : ledgerData.closingBalance < 0 ? 'text-indigo-700' : 'text-emerald-700'}`}>
                  {formatCurrency(Math.abs(ledgerData.closingBalance))}
                </p>
                <p className="text-[11px] text-gray-500 mt-0.5">
                  {ledgerData.closingBalance > 0
                    ? 'Outstanding balance owed'
                    : ledgerData.closingBalance < 0
                    ? 'Vendor advance credit balance'
                    : 'All accounts settled'}
                </p>
              </div>
            </div>
          )}

          {/* Master Ledger Statement Table */}
          <div className="card overflow-hidden">
            {isLedgerLoading ? (
              <LoadingSpinner />
            ) : !ledgerData || ledgerData.entries.length === 0 ? (
              <EmptyState
                title="No ledger entries in this period"
                description="No payable bills or vendor payments found in the selected filters."
                icon={<BookOpen className="w-12 h-12 text-gray-400" />}
              />
            ) : (
              <div className="table-container">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      {ledgerVendorId === 'all' && <th>Vendor</th>}
                      <th>Type</th>
                      <th>Bill / Voucher #</th>
                      <th>Particulars &amp; Notes</th>
                      <th>Paid By (Source)</th>
                      <th className="text-right">Debit (Dr - Bill)</th>
                      <th className="text-right">Credit (Cr - Paid)</th>
                      <th className="text-right pr-4">Running Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {/* Opening Balance Row if prior activity exists */}
                    {((ledgerData.openingDebit || 0) > 0 || (ledgerData.openingCredit || 0) > 0) && (
                      <tr className="bg-indigo-50/40 font-semibold text-xs border-b border-indigo-100">
                        <td className="text-indigo-800 whitespace-nowrap">{formatDate(dateRange.startDate)}</td>
                        {ledgerVendorId === 'all' && <td className="text-indigo-800">—</td>}
                        <td>
                          <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-bold">
                            OPENING BAL
                          </span>
                        </td>
                        <td>—</td>
                        <td className="text-indigo-900">Opening Balance Brought Forward (Prior Transactions)</td>
                        <td>—</td>
                        <td className="text-right text-gray-700">{formatCurrency(ledgerData.openingDebit || 0)}</td>
                        <td className="text-right text-emerald-700">{formatCurrency(ledgerData.openingCredit || 0)}</td>
                        <td className="text-right pr-4 font-bold">
                          {(ledgerData.openingBalance || 0) > 0 ? (
                            <span className="text-rose-600">{formatCurrency(ledgerData.openingBalance || 0)} Dr</span>
                          ) : (ledgerData.openingBalance || 0) < 0 ? (
                            <span className="text-indigo-700">{formatCurrency(Math.abs(ledgerData.openingBalance || 0))} Cr</span>
                          ) : (
                            <span className="text-emerald-600">₹0.00</span>
                          )}
                        </td>
                      </tr>
                    )}

                    {ledgerData.entries.map((entry, idx) => {
                      const isDebit = entry.type === 'debit';
                      const isPartnerPaid = entry.paidBy === 'partner' || Boolean(entry.paidByPartner);
                      const partnerName = entry.paidByPartner && typeof entry.paidByPartner === 'object'
                        ? (entry.paidByPartner as Partner).name
                        : (partners.find(p => p._id === entry.paidByPartner)?.name || (isPartnerPaid ? 'Partner' : ''));

                      return (
                        <tr key={entry.id || idx} className={`transition-colors ${isDebit ? 'hover:bg-blue-50/20' : 'hover:bg-emerald-50/20'}`}>
                          <td className="whitespace-nowrap font-medium text-gray-800 text-xs">
                            {formatDate(entry.date)}
                          </td>

                          {ledgerVendorId === 'all' && (
                            <td className="font-bold text-gray-900 text-xs whitespace-nowrap">
                              {entry.vendorName || 'Vendor'}
                            </td>
                          )}

                          <td>
                            {isDebit ? (
                              <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border ${
                                entry.entryType === 'payable'
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : 'bg-blue-50 text-blue-700 border-blue-200'
                              }`}>
                                <ArrowUpRight className="w-3 h-3" /> {entry.entryType === 'payable' ? 'DEBIT (Payable)' : 'DEBIT (Bill)'}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <ArrowDownLeft className="w-3 h-3 text-emerald-600" /> CREDIT (Paid)
                              </span>
                            )}
                          </td>

                          <td className="font-mono text-xs whitespace-nowrap">
                            {entry.paymentNumber ? (
                              <span className="font-semibold text-emerald-700">{entry.paymentNumber}</span>
                            ) : entry.invoiceNumber ? (
                              <span className="font-semibold text-gray-800">#{entry.invoiceNumber}</span>
                            ) : entry.referenceNumber ? (
                              <span className="text-gray-600">{entry.referenceNumber}</span>
                            ) : (
                              <span className="text-gray-400">—</span>
                            )}
                          </td>

                          <td className="text-xs text-gray-800 max-w-sm">
                            <span className="font-medium block">{entry.description}</span>
                            {entry.notes && <span className="block text-[11px] text-gray-600 mt-0.5">{entry.notes}</span>}
                            {entry.referenceNumber && <span className="block text-[10px] font-mono text-gray-400">UTR/Ref: {entry.referenceNumber}</span>}
                            {entry.allocations && entry.allocations.length > 0 && (
                              <div className="mt-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedAllocIds((prev) => ({
                                      ...prev,
                                      [entry.id]: !prev[entry.id],
                                    }))
                                  }
                                  className="text-[10px] font-medium text-gray-400 hover:text-indigo-700 underline decoration-dotted cursor-pointer"
                                >
                                  {expandedAllocIds[entry.id]
                                    ? 'Hide bill breakup'
                                    : `${entry.allocations.length} ${entry.allocations.length === 1 ? 'bill' : 'bills'} adjusted`}
                                </button>
                                {expandedAllocIds[entry.id] && (
                                  <div className="flex flex-wrap gap-1 mt-1">
                                    {entry.allocations.map((a, aIdx) => (
                                      <span
                                        key={`${a.targetId}-${aIdx}`}
                                        className="px-1.5 py-0.2 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-mono text-emerald-800"
                                      >
                                        #{a.invoiceNumber || a.targetId.slice(-4)}: {formatCurrency(a.amount)}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>

                          <td className="text-xs">
                            {!isDebit ? (
                              isPartnerPaid && partnerName ? (
                                <div>
                                  <span className="font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 inline-flex items-center gap-1 text-[11px]">
                                    👤 {partnerName}
                                  </span>
                                  <span className="text-[10px] text-gray-400 block font-mono mt-0.5">
                                    via {entry.paymentMode ? entry.paymentMode.replace(/_/g, ' ').toUpperCase() : 'UPI'}
                                  </span>
                                </div>
                              ) : (
                                <div>
                                  <span className="font-semibold text-blue-800 bg-blue-50 px-2 py-0.5 rounded border border-blue-200 inline-flex items-center gap-1 text-[11px]">
                                    🏢 Business Account
                                  </span>
                                  <span className="text-[10px] text-gray-400 block font-mono mt-0.5">
                                    via {entry.paymentMode ? entry.paymentMode.replace(/_/g, ' ').toUpperCase() : 'BANK'}
                                  </span>
                                </div>
                              )
                            ) : (
                              <span className="text-gray-400">—</span>
                            )}
                          </td>

                          <td className="text-right font-bold text-gray-900 text-xs sm:text-sm">
                            {isDebit ? formatCurrency(entry.debit) : '—'}
                          </td>

                          <td className="text-right font-bold text-emerald-700 text-xs sm:text-sm">
                            {!isDebit ? formatCurrency(entry.credit) : '—'}
                          </td>

                          <td className="text-right font-bold text-xs sm:text-sm pr-4 whitespace-nowrap">
                            {entry.runningBalance > 0 ? (
                              <span className="text-rose-600">
                                {formatCurrency(entry.runningBalance)} <span className="text-[10px] font-semibold">Dr</span>
                              </span>
                            ) : entry.runningBalance < 0 ? (
                              <span className="text-indigo-700">
                                {formatCurrency(Math.abs(entry.runningBalance))} <span className="text-[10px] font-semibold">Cr</span>
                              </span>
                            ) : (
                              <span className="text-emerald-600">₹0.00</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot className="bg-gray-50 font-bold text-xs border-t-2 border-gray-300">
                    <tr>
                      <td colSpan={ledgerVendorId === 'all' ? 6 : 5} className="py-3 px-4 text-right uppercase text-gray-600">
                        Period Statement Summary:
                      </td>
                      <td className="py-3 px-3 text-right text-gray-900 text-sm">
                        {formatCurrency(ledgerData.totalDebit)}
                      </td>
                      <td className="py-3 px-3 text-right text-emerald-700 text-sm">
                        {formatCurrency(ledgerData.totalCredit)}
                      </td>
                      <td className="py-3 px-4 text-right text-sm">
                        {ledgerData.closingBalance > 0 ? (
                          <span className="text-rose-600">{formatCurrency(ledgerData.closingBalance)} Dr</span>
                        ) : ledgerData.closingBalance < 0 ? (
                          <span className="text-indigo-700">{formatCurrency(Math.abs(ledgerData.closingBalance))} Cr</span>
                        ) : (
                          <span className="text-emerald-600">₹0.00 Settled</span>
                        )}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL: Unified Record Vendor Payment (Supports Date, Amount ₹10k+, FIFO/Specific/Advance, Business/Partner) */}
      <RecordVendorPaymentModal
        isOpen={isVendorPaymentModalOpen}
        onClose={() => {
          setIsVendorPaymentModalOpen(false);
          setVendorPayModalTarget(undefined);
        }}
        initialVendorId={vendorPayModalTarget}
        vendorSummaries={accountingSummary?.vendors}
      />

      {/* MODAL: Add / Edit General Payable Entry */}
      <AddPayableModal
        isOpen={isPayableModalOpen}
        onClose={() => {
          setIsPayableModalOpen(false);
          setEditingPayable(null);
        }}
        editingPayable={editingPayable}
        initialVendorId={selectedVendorFilter !== 'all' ? selectedVendorFilter : undefined}
      />

      {/* MODAL: Vendor Ledger Popup (Triggered from Bill row or chip) */}
      {isLedgerModalOpen && (
        <Modal
          isOpen={isLedgerModalOpen}
          onClose={() => setIsLedgerModalOpen(false)}
          title={`Vendor Ledger Statement — ${popupLedgerData?.vendor.name || 'Vendor'}`}
          size="xl"
          footer={
            <div className="flex items-center justify-between w-full flex-wrap gap-2">
              <div className="flex items-center gap-2">
                {popupLedgerData && (
                  <button
                    onClick={() => {
                      const vId = popupLedgerData.vendor._id;
                      setIsLedgerModalOpen(false);
                      openPayVendor({ vendorId: vId });
                    }}
                    className="btn-primary bg-emerald-600 hover:bg-emerald-700 inline-flex items-center gap-1.5 text-xs px-3.5 py-1.5 cursor-pointer"
                  >
                    <CreditCard className="w-4 h-4" /> Record Payment (Credit)
                  </button>
                )}
                {popupLedgerData && (
                  <button
                    onClick={() => {
                      const vId = popupLedgerData.vendor._id;
                      setIsLedgerModalOpen(false);
                      setLedgerVendorId(vId);
                      switchTab('ledger');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-primary-300 text-primary-700 hover:bg-primary-50 text-xs font-semibold cursor-pointer"
                  >
                    Open Full Khaata Tab
                  </button>
                )}
              </div>
              <button onClick={() => setIsLedgerModalOpen(false)} className="btn-secondary">
                Close
              </button>
            </div>
          }
        >
          {isPopupLedgerLoading ? (
            <LoadingSpinner />
          ) : !popupLedgerData ? (
            <EmptyState title="Vendor not found" description="Unable to load vendor ledger data." />
          ) : (
            <div className="space-y-4">
              {/* Financial Summary */}
              <div className="grid grid-cols-3 gap-3 p-3.5 bg-gray-50 rounded-xl border border-gray-200 text-center text-xs">
                <div>
                  <span className="text-gray-500 font-medium block">Total Debits (Bills)</span>
                  <span className="text-base font-bold text-gray-900 mt-0.5 block">{formatCurrency(popupLedgerData.totalDebit)}</span>
                </div>
                <div>
                  <span className="text-gray-500 font-medium block">Total Credits (Paid)</span>
                  <span className="text-base font-bold text-emerald-700 mt-0.5 block">{formatCurrency(popupLedgerData.totalCredit)}</span>
                </div>
                <div>
                  <span className="text-rose-500 font-medium block">Net Closing Balance</span>
                  <span className={`text-base font-bold mt-0.5 block ${popupLedgerData.closingBalance > 0 ? 'text-rose-600' : popupLedgerData.closingBalance < 0 ? 'text-indigo-700' : 'text-emerald-600'}`}>
                    {formatCurrency(Math.abs(popupLedgerData.closingBalance))} {popupLedgerData.closingBalance > 0 ? 'Dr' : popupLedgerData.closingBalance < 0 ? 'Cr (Adv)' : ''}
                  </span>
                </div>
              </div>

              {/* Transactions Table */}
              <div className="border border-gray-200 rounded-xl overflow-hidden max-h-[420px] overflow-y-auto">
                <table className="min-w-full divide-y divide-gray-200 text-xs">
                  <thead className="bg-gray-50 text-gray-600 font-semibold sticky top-0 z-10">
                    <tr>
                      <th className="py-2 px-3 text-left">Date</th>
                      <th className="py-2 px-3 text-left">Type</th>
                      <th className="py-2 px-3 text-left">Particulars / Description</th>
                      <th className="py-2 px-3 text-left">Paid By (Person / Source)</th>
                      <th className="py-2 px-3 text-right">Debit (Dr)</th>
                      <th className="py-2 px-3 text-right">Credit (Cr)</th>
                      <th className="py-2 px-3 text-right">Balance Due</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {popupLedgerData.entries.map((entry, idx) => {
                      const isDebit = entry.type === 'debit';
                      const isPartnerPaid = entry.paidBy === 'partner' || Boolean(entry.paidByPartner);
                      const partnerName = entry.paidByPartner && typeof entry.paidByPartner === 'object'
                        ? (entry.paidByPartner as Partner).name
                        : (partners.find(p => p._id === entry.paidByPartner)?.name || (isPartnerPaid ? 'Partner' : ''));

                      return (
                        <tr key={entry.id || idx} className={isDebit ? 'hover:bg-blue-50/20' : 'hover:bg-emerald-50/20'}>
                          <td className="py-2 px-3 whitespace-nowrap text-gray-700">
                            {formatDate(entry.date)}
                          </td>
                          <td className="py-2 px-3">
                            {isDebit ? (
                              <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                                DEBIT
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                CREDIT
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-gray-800">
                            <span className="font-semibold block">{entry.description}</span>
                            {entry.referenceNumber && (
                              <span className="text-[10px] font-mono text-gray-400">Ref: {entry.referenceNumber}</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-gray-700">
                            {!isDebit ? (
                              isPartnerPaid && partnerName ? (
                                <span className="font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 inline-flex items-center gap-1 text-[11px]">
                                  👤 {partnerName}
                                </span>
                              ) : (
                                <span className="font-semibold text-blue-800 bg-blue-50 px-2 py-0.5 rounded border border-blue-200 inline-flex items-center gap-1 text-[11px]">
                                  🏢 Business Account
                                </span>
                              )
                            ) : '—'}
                          </td>
                          <td className="py-2 px-3 text-right font-bold text-gray-900">
                            {isDebit ? formatCurrency(entry.debit) : '—'}
                          </td>
                          <td className="py-2 px-3 text-right font-bold text-emerald-700">
                            {!isDebit ? formatCurrency(entry.credit) : '—'}
                          </td>
                          <td className="py-2 px-3 text-right font-bold">
                            {entry.runningBalance > 0 ? (
                              <span className="text-rose-600">{formatCurrency(entry.runningBalance)} Dr</span>
                            ) : entry.runningBalance < 0 ? (
                              <span className="text-indigo-700">{formatCurrency(Math.abs(entry.runningBalance))} Cr</span>
                            ) : (
                              <span className="text-emerald-600">₹0.00</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </Modal>
      )}

      {/* Record Payment for Single Bill / Invoice Modal */}
      {payingBill && (
        <Modal
          isOpen={!!payingBill}
          onClose={() => setPayingBill(null)}
          title={`Record Payment — ${payingBill.label}`}
          size="md"
          footer={
            <div className="flex gap-2 justify-end">
              <button onClick={() => setPayingBill(null)} className="btn-secondary">
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmBillPayment}
                disabled={recordPaymentMut.isPending}
                className="btn-primary min-w-[140px] flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-700"
              >
                {recordPaymentMut.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                {recordPaymentMut.isPending ? 'Recording...' : 'Confirm Payment'}
              </button>
            </div>
          }
        >
          {(() => {
            const dueInRupees = paiseToRupees(payingBill.dueAmount);

            return (
              <div className="space-y-4">
                <div className="p-4 bg-gray-50 rounded-xl border border-gray-200 space-y-2">
                  <div className="flex justify-between items-center text-xs text-gray-500">
                    <span>Vendor: <strong className="text-gray-800 font-semibold">{payingBill.vendorName}</strong></span>
                    <span>Date: <strong className="text-gray-800">{formatDate(payingBill.date)}</strong></span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-gray-200 text-center">
                    <div>
                      <p className="text-[11px] text-gray-400">Total Bill (Dr)</p>
                      <p className="text-sm font-bold text-gray-800">{formatCurrency(payingBill.totalAmount)}</p>
                    </div>
                    <div>
                      <p className="text-[11px] text-gray-400">Paid So Far (Cr)</p>
                      <p className="text-sm font-bold text-emerald-600">{formatCurrency(payingBill.paidAmount)}</p>
                    </div>
                    <div>
                      <p className="text-[11px] text-rose-500 font-semibold">Remaining Due</p>
                      <p className="text-sm font-bold text-rose-600">{formatCurrency(payingBill.dueAmount)}</p>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between bg-primary-50/60 p-2.5 rounded-lg border border-primary-200">
                  <span className="text-xs text-primary-800 font-medium">Quick Shortcut:</span>
                  <button
                    type="button"
                    onClick={() => setPaymentAmount(dueInRupees)}
                    className="text-xs px-3 py-1 rounded-md bg-primary-600 hover:bg-primary-700 text-white font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    ⚡ Pay Full Due ({formatCurrency(payingBill.dueAmount)})
                  </button>
                </div>

                <div className="space-y-3.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="label font-bold text-gray-800">Payment Amount (Credit) ₹ *</label>
                      <input
                        type="number"
                        min="1"
                        max={dueInRupees}
                        step="0.01"
                        value={paymentAmount || ''}
                        onChange={e => setPaymentAmount(Number(e.target.value))}
                        className="input font-bold text-base bg-white"
                        placeholder="e.g. 5000"
                      />
                      <p className="text-[11px] text-gray-500 mt-1">
                        Max payable: {formatCurrency(payingBill.dueAmount)}
                      </p>
                    </div>

                    <div>
                      <label className="label">Payment Date *</label>
                      <input
                        type="date"
                        value={paymentDate}
                        onChange={e => setPaymentDate(e.target.value)}
                        className="input"
                      />
                    </div>
                  </div>

                  {/* Payer Source Selector: Business Account vs Partner / Person */}
                  <div>
                    <label className="label font-bold text-gray-800 text-xs">Payment Paid By (Source) *</label>
                    <div className="grid grid-cols-2 gap-3 mt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setPaymentPaidBy('business');
                          setPaidByPartner('');
                        }}
                        className={`p-3 rounded-xl border text-left transition-all flex items-center gap-2.5 cursor-pointer ${
                          paymentPaidBy === 'business'
                            ? 'bg-blue-50/80 border-blue-500 text-blue-900 shadow-xs ring-1 ring-blue-500'
                            : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                          paymentPaidBy === 'business' ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-500'
                        }`}>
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
                          setPaymentPaidBy('partner');
                          if (!paidByPartner && partners.length > 0) {
                            setPaidByPartner(partners[0]._id);
                          }
                        }}
                        className={`p-3 rounded-xl border text-left transition-all flex items-center gap-2.5 cursor-pointer ${
                          paymentPaidBy === 'partner'
                            ? 'bg-amber-50/80 border-amber-500 text-amber-900 shadow-xs ring-1 ring-amber-500'
                            : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                          paymentPaidBy === 'partner' ? 'bg-amber-600 text-white' : 'bg-gray-100 text-gray-500'
                        }`}>
                          <User className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="font-bold text-xs">Partner / Person</p>
                          <p className="text-[10px] text-gray-500">Paid from personal funds</p>
                        </div>
                      </button>
                    </div>
                  </div>

                  {paymentPaidBy === 'partner' ? (
                    <div className="p-3.5 bg-amber-50/80 rounded-xl border border-amber-200 space-y-2">
                      <label className="label font-bold text-amber-900 text-xs">Which Partner / Person Paid? *</label>
                      <select
                        value={paidByPartner}
                        onChange={e => setPaidByPartner(e.target.value)}
                        className="select bg-white border-amber-300 font-semibold text-gray-800"
                      >
                        <option value="">Select Partner / Person Name</option>
                        {partners.map(p => (
                          <option key={p._id} value={p._id}>
                            👤 {p.name}
                          </option>
                        ))}
                      </select>
                      <p className="text-[11px] text-amber-800 flex items-center gap-1.5 mt-1 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-amber-700" />
                        Recorded in <strong>Partner Settlements</strong> so this partner gets credited/reimbursed.
                      </p>
                    </div>
                  ) : (
                    <div className="p-2.5 bg-blue-50/50 rounded-lg border border-blue-200/70 text-xs text-blue-800 flex items-center gap-2">
                      <Building2 className="w-4 h-4 text-blue-600 shrink-0" />
                      <span>Paid directly from business / company funds (Bank Account / Current Account / Cash).</span>
                    </div>
                  )}

                  <div>
                    <label className="label font-semibold text-xs">Payment Method / Mode *</label>
                    <select
                      value={paymentMode}
                      onChange={e => setPaymentMode(e.target.value as PaymentMode)}
                      className="select font-medium text-xs sm:text-sm"
                    >
                      <option value="upi">UPI (GPay / PhonePe / Paytm / BHIM)</option>
                      <option value="bank_transfer">Bank Transfer (NEFT / IMPS / RTGS / Net Banking)</option>
                      <option value="cash">Cash</option>
                      <option value="cheque">Cheque</option>
                      <option value="other">Other</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="label text-xs">Reference / UTR / Cheque Number</label>
                      <input
                        type="text"
                        value={referenceNumber}
                        onChange={e => setReferenceNumber(e.target.value)}
                        placeholder="e.g. UPI-1234567890"
                        className="input font-mono text-sm"
                      />
                    </div>
                    <div>
                      <label className="label text-xs">Payment Notes</label>
                      <input
                        type="text"
                        value={paymentNotes}
                        onChange={e => setPaymentNotes(e.target.value)}
                        placeholder="e.g. Paid via GPay bank transfer"
                        className="input text-sm"
                      />
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
        </Modal>
      )}

      {/* Add / Edit Purchase Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingPurchase(null);
        }}
        title={editingPurchase ? 'Edit Stock Purchase' : 'Add Stock Purchase'}
        size="md"
        footer={
          <div className="flex gap-2 justify-end">
            <button
              onClick={() => {
                setIsModalOpen(false);
                setEditingPurchase(null);
              }}
              className="btn-secondary"
            >
              Cancel
            </button>
            <button
              form="purchase-form"
              type="submit"
              disabled={isSubmitting}
              className="btn-primary min-w-[140px] flex items-center justify-center gap-1.5"
            >
              {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              {isSubmitting
                ? (editingPurchase ? 'Updating Purchase...' : 'Saving Purchase...')
                : (editingPurchase ? 'Update Purchase' : 'Save Purchase')}
            </button>
          </div>
        }
      >
        <form id="purchase-form" onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div className="bg-primary-50/70 border border-primary-200 rounded-xl p-3 text-xs text-primary-800">
            <span className="font-bold">⚡ Direct Total Quantity Mode:</span> Simply enter the total quantity and price. No need to select perfume names or categories. The purchased units add straight to your total stock pool.
          </div>

          {activeAccountId === 'all' && !editingPurchase && accounts.length > 0 && (
            <div>
              <label className="label">Business Account (GSTIN) *</label>
              <select {...register('businessAccount')} className="select" required>
                {accounts.map(acc => (
                  <option key={acc._id} value={acc._id}>
                    {acc.tradeName || acc.name} ({acc.gstin})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="label">Purchase Date *</label>
              <input type="date" {...register('purchaseDate')} className="input" />
              {errors.purchaseDate && <p className="text-xs text-red-500 mt-1">{errors.purchaseDate.message}</p>}
            </div>
            <div>
              <label className="label">Vendor *</label>
              <select {...register('vendor')} className="select">
                <option value="">Select vendor</option>
                {vendors.map(v => <option key={v._id} value={v._id}>{v.name}</option>)}
              </select>
              {errors.vendor && <p className="text-xs text-red-500 mt-1">{errors.vendor.message}</p>}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-bold text-gray-700">Invoice / Bill Number</label>
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    ⚡ Auto Seq #{nextSequenceNumber}
                  </span>
                  <button
                    type="button"
                    onClick={() => setValue('vendorInvoiceNumber', nextSequenceNumber)}
                    className="text-[11px] text-primary-600 hover:text-primary-800 font-medium hover:underline"
                    title="Reset to next sequential number"
                  >
                    Reset
                  </button>
                </div>
              </div>
              <input
                {...register('vendorInvoiceNumber')}
                className="input font-mono font-semibold text-gray-900"
                placeholder={`e.g. ${nextSequenceNumber}`}
              />
              <p className="text-[11px] text-gray-500 mt-1">
                Auto-sequenced from latest bill. You can edit or keep this number.
              </p>
            </div>
            <div>
              <label className="label">Payment Status</label>
              <select {...register('paymentStatus')} className="select">
                <option value="unpaid">Unpaid (Balance Due)</option>
                <option value="paid">Paid (Fully Paid)</option>
                <option value="partial">Partial</option>
              </select>
            </div>
          </div>

          {/* Direct Quantity & Unit Price */}
          <div className="p-4 bg-gray-50 rounded-xl border border-gray-200 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="label font-bold text-gray-800">Total Quantity Purchased *</label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  {...register('totalQuantity', { valueAsNumber: true })}
                  className="input font-bold text-base bg-white"
                  placeholder="e.g. 100"
                />
                {errors.totalQuantity && <p className="text-xs text-red-500 mt-1">{errors.totalQuantity.message}</p>}
              </div>

              <div>
                <label className="label font-bold text-gray-800">Price Per Unit (₹) *</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  {...register('purchasePricePerUnit', { valueAsNumber: true })}
                  className="input font-bold text-base bg-white"
                  placeholder="e.g. 55.00"
                />
                {errors.purchasePricePerUnit && <p className="text-xs text-red-500 mt-1">{errors.purchasePricePerUnit.message}</p>}
              </div>
            </div>
          </div>

          {/* Adjustments: Discount, Additional Costs, Tax */}
          <div className="border-t border-gray-200 pt-3">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="label text-xs">Discount (₹)</label>
                <input type="number" step="0.01" {...register('discount', { valueAsNumber: true })} className="input text-sm" />
              </div>
              <div>
                <label className="label text-xs">Additional Costs (₹)</label>
                <input type="number" step="0.01" {...register('additionalCosts', { valueAsNumber: true })} className="input text-sm" />
              </div>
              <div>
                <label className="label text-xs">Tax (₹)</label>
                <input type="number" step="0.01" {...register('taxAmount', { valueAsNumber: true })} className="input text-sm" />
              </div>
            </div>
          </div>

          {/* Calculation Summary */}
          {itemsSubtotal > 0 && (
            <div className="p-3.5 bg-gray-50 rounded-xl border border-gray-200 text-sm space-y-1.5">
              <div className="flex justify-between text-gray-600">
                <span>Items Subtotal ({qty} units × ₹{unitPrice}):</span>
                <span>{formatCurrency(rupeesToPaise(itemsSubtotal))}</span>
              </div>
              {disc > 0 && (
                <div className="flex justify-between text-emerald-600">
                  <span>− Discount:</span>
                  <span>− {formatCurrency(rupeesToPaise(disc))}</span>
                </div>
              )}
              {addCosts > 0 && (
                <div className="flex justify-between text-gray-600">
                  <span>+ Additional Costs:</span>
                  <span>+ {formatCurrency(rupeesToPaise(addCosts))}</span>
                </div>
              )}
              {tax > 0 && (
                <div className="flex justify-between text-gray-600">
                  <span>+ Tax:</span>
                  <span>+ {formatCurrency(rupeesToPaise(tax))}</span>
                </div>
              )}
              <div className="flex justify-between font-bold text-gray-900 border-t border-gray-200 pt-2 text-base">
                <span>Total Amount:</span>
                <span className="text-primary-700">{formatCurrency(rupeesToPaise(total))}</span>
              </div>
            </div>
          )}

          <div>
            <label className="label text-xs">Notes</label>
            <textarea {...register('notes')} className="input resize-none text-sm" rows={2} placeholder="Optional purchase notes..." />
          </div>
        </form>
      </Modal>

      {/* Invoice Details & Payment Ledger Quick View Modal */}
      {activeViewingPurchase && (
        <Modal
          isOpen={!!activeViewingPurchase}
          onClose={() => setViewingPurchase(null)}
          title={`Purchase Invoice: #${activeViewingPurchase.vendorInvoiceNumber || activeViewingPurchase._id.slice(-6)}`}
          size="lg"
          footer={
            <div className="flex items-center justify-between w-full">
              <div className="flex items-center gap-2">
                {(activeViewingPurchase.dueAmount ?? Math.max(0, activeViewingPurchase.totalAmount - (activeViewingPurchase.paidAmount || 0))) > 0 && (
                  <button
                    onClick={() => {
                      const p = activeViewingPurchase;
                      const vend = typeof p.vendor === 'object' ? p.vendor : vendors.find(v => v._id === p.vendor);
                      const paidAmt = p.paidAmount !== undefined ? p.paidAmount : (p.paymentStatus === 'paid' ? p.totalAmount : 0);
                      const dueAmt = p.dueAmount !== undefined ? p.dueAmount : Math.max(0, p.totalAmount - paidAmt);
                      openRecordBillPayment({
                        kind: 'stock',
                        _id: p._id,
                        date: p.purchaseDate,
                        vendorId: typeof p.vendor === 'object' ? p.vendor._id : p.vendor,
                        vendorName: (vend as Vendor)?.name || '—',
                        invoiceNumber: p.vendorInvoiceNumber,
                        categoryOrQtyLabel: `${p.totalQuantity || 0}u`,
                        totalAmount: p.totalAmount,
                        paidAmount: paidAmt,
                        dueAmount: dueAmt,
                        paymentStatus: p.paymentStatus,
                        stockPurchase: p,
                      });
                    }}
                    className="btn-primary bg-emerald-600 hover:bg-emerald-700 inline-flex items-center gap-1.5 text-xs px-3.5 py-1.5"
                  >
                    <CreditCard className="w-4 h-4" /> Record Payment
                  </button>
                )}
                <button
                  onClick={() => {
                    const vend = activeViewingPurchase.vendor;
                    const vId = typeof vend === 'object' ? vend._id : vend;
                    if (vId) {
                      setViewingPurchase(null);
                      openLedgerPopupForVendor(vId as string);
                    }
                  }}
                  className="px-3 py-1.5 rounded-lg border border-primary-300 text-primary-700 hover:bg-primary-50 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                >
                  <BookOpen className="w-3.5 h-3.5" /> View Vendor Ledger
                </button>
              </div>
              <div className="flex gap-2">
                <button onClick={() => setViewingPurchase(null)} className="btn-secondary">Close</button>
                <button
                  onClick={() => {
                    const p = activeViewingPurchase;
                    setViewingPurchase(null);
                    openEdit(p);
                  }}
                  className="btn-primary"
                >
                  <Edit2 className="w-4 h-4" /> Edit Purchase
                </button>
              </div>
            </div>
          }
        >
          {(() => {
            const vend = typeof activeViewingPurchase.vendor === 'object' ? activeViewingPurchase.vendor : vendors.find(v => v._id === activeViewingPurchase.vendor);
            const paid = activeViewingPurchase.paidAmount !== undefined ? activeViewingPurchase.paidAmount : (activeViewingPurchase.paymentStatus === 'paid' ? activeViewingPurchase.totalAmount : 0);
            const due = activeViewingPurchase.dueAmount !== undefined ? activeViewingPurchase.dueAmount : Math.max(0, activeViewingPurchase.totalAmount - paid);
            const payments = Array.isArray(activeViewingPurchase.payments) ? activeViewingPurchase.payments : [];

            return (
              <div className="space-y-5">
                {/* Header info */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-gray-50 p-3.5 rounded-xl border border-gray-200 text-xs">
                  <div>
                    <span className="text-gray-400 block font-medium">Date</span>
                    <span className="font-semibold text-gray-800">{formatDate(activeViewingPurchase.purchaseDate)}</span>
                  </div>
                  <div>
                    <span className="text-gray-400 block font-medium">Vendor</span>
                    <span className="font-semibold text-gray-800">
                      {vend?.name || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-gray-400 block font-medium">Invoice #</span>
                    <span className="font-mono font-semibold text-gray-800">{activeViewingPurchase.vendorInvoiceNumber || '—'}</span>
                  </div>
                  <div>
                    <span className="text-gray-400 block font-medium">Payment Status</span>
                    <span className={`inline-block px-2 py-0.5 rounded text-xs font-bold uppercase ${paymentColors[activeViewingPurchase.paymentStatus]}`}>
                      {activeViewingPurchase.paymentStatus}
                    </span>
                  </div>
                </div>

                {/* Accounting Due Overview Banner */}
                <div className="grid grid-cols-3 gap-3 p-4 bg-gradient-to-r from-gray-50 to-primary-50/30 rounded-xl border border-gray-200 text-center">
                  <div>
                    <span className="text-xs text-gray-500 font-medium block">Total Invoiced (Dr)</span>
                    <span className="text-lg font-bold text-gray-900">{formatCurrency(activeViewingPurchase.totalAmount)}</span>
                  </div>
                  <div>
                    <span className="text-xs text-gray-500 font-medium block">Amount Paid (Cr)</span>
                    <span className="text-lg font-bold text-emerald-700">{formatCurrency(paid)}</span>
                  </div>
                  <div>
                    <span className="text-xs text-rose-500 font-medium block">Remaining Due</span>
                    <span className={`text-lg font-bold ${due > 0 ? 'text-rose-600' : 'text-emerald-600'}`}>
                      {formatCurrency(due)}
                    </span>
                  </div>
                </div>

                {/* Quantity and Price summary */}
                <div className="p-3.5 bg-gray-50 rounded-xl border border-gray-200 flex justify-between items-center text-xs">
                  <div>
                    <span className="text-gray-500 block">Total Units Added:</span>
                    <span className="font-bold text-gray-900 text-sm">
                      {(activeViewingPurchase.totalQuantity || (Array.isArray(activeViewingPurchase.items) ? activeViewingPurchase.items.reduce((s, it) => s + (it.quantityPurchased || 0), 0) : 0)).toLocaleString()} units
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="text-gray-500 block">Calculated Price / Unit:</span>
                    <span className="font-bold text-gray-900 text-sm">
                      {formatCurrency(
                        activeViewingPurchase.purchasePricePerUnit !== undefined && activeViewingPurchase.purchasePricePerUnit > 0
                          ? activeViewingPurchase.purchasePricePerUnit
                          : ((activeViewingPurchase.totalQuantity || 1) > 0 ? Math.round(activeViewingPurchase.totalAmount / (activeViewingPurchase.totalQuantity || 1)) : 0)
                      )}
                    </span>
                  </div>
                </div>

                {/* Payment History Ledger */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                      <CreditCard className="w-4 h-4 text-emerald-600" />
                      Payment History Ledger (Credits)
                      <span className="text-xs font-normal text-gray-500">({payments.length} entries)</span>
                    </h3>
                    {due > 0 && (
                      <button
                        onClick={() => {
                          const p = activeViewingPurchase;
                          openRecordBillPayment({
                            kind: 'stock',
                            _id: p._id,
                            date: p.purchaseDate,
                            vendorId: typeof p.vendor === 'object' ? p.vendor._id : p.vendor,
                            vendorName: vend?.name || '—',
                            invoiceNumber: p.vendorInvoiceNumber,
                            categoryOrQtyLabel: `${p.totalQuantity || 0}u`,
                            totalAmount: p.totalAmount,
                            paidAmount: paid,
                            dueAmount: due,
                            paymentStatus: p.paymentStatus,
                            stockPurchase: p,
                          });
                        }}
                        className="text-xs text-emerald-700 hover:text-emerald-800 font-semibold inline-flex items-center gap-1 hover:underline"
                      >
                        <Plus className="w-3.5 h-3.5" /> Add Payment
                      </button>
                    )}
                  </div>

                  {payments.length === 0 ? (
                    <div className="p-4 bg-gray-50 rounded-xl border border-dashed border-gray-300 text-center">
                      <p className="text-xs text-gray-500">
                        {activeViewingPurchase.paymentStatus === 'paid'
                          ? 'This bill was marked as Paid in full directly upon entry.'
                          : 'No individual payment entries recorded yet for this invoice.'}
                      </p>
                      {due > 0 && (
                        <button
                          onClick={() => {
                            const p = activeViewingPurchase;
                            openRecordBillPayment({
                              kind: 'stock',
                              _id: p._id,
                              date: p.purchaseDate,
                              vendorId: typeof p.vendor === 'object' ? p.vendor._id : p.vendor,
                              vendorName: vend?.name || '—',
                              invoiceNumber: p.vendorInvoiceNumber,
                              categoryOrQtyLabel: `${p.totalQuantity || 0}u`,
                              totalAmount: p.totalAmount,
                              paidAmount: paid,
                              dueAmount: due,
                              paymentStatus: p.paymentStatus,
                              stockPurchase: p,
                            });
                          }}
                          className="btn-primary mt-2 text-xs py-1.5 px-3 bg-emerald-600 hover:bg-emerald-700"
                        >
                          <CreditCard className="w-3.5 h-3.5 mr-1" /> Record First Payment
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="border border-gray-200 rounded-xl overflow-hidden">
                      <table className="min-w-full divide-y divide-gray-200 text-xs">
                        <thead className="bg-gray-50 text-gray-600 font-semibold">
                          <tr>
                            <th className="py-2 px-3 text-left">Date</th>
                            <th className="py-2 px-3 text-left">Paid By (Person / Source)</th>
                            <th className="py-2 px-3 text-left">Mode</th>
                            <th className="py-2 px-3 text-left">Reference / Notes</th>
                            <th className="py-2 px-3 text-right">Amount (Cr)</th>
                            <th className="py-2 px-3 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 bg-white">
                          {payments.map(pay => {
                            const isPartner = pay.paidBy === 'partner' || Boolean(pay.paidByPartner);
                            const partnerName = pay.paidByPartner && typeof pay.paidByPartner === 'object'
                              ? (pay.paidByPartner as Partner).name
                              : (partners.find(p => p._id === pay.paidByPartner)?.name || (isPartner ? 'Partner' : ''));

                            return (
                              <tr key={pay._id} className="hover:bg-gray-50/60">
                                <td className="py-2 px-3 whitespace-nowrap text-gray-700">
                                  {formatDate(pay.paymentDate)}
                                </td>
                                <td className="py-2 px-3">
                                  {isPartner && partnerName ? (
                                    <span className="font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 inline-flex items-center gap-1 text-[11px]">
                                      👤 {partnerName}
                                    </span>
                                  ) : (
                                    <span className="font-semibold text-blue-800 bg-blue-50 px-2 py-0.5 rounded border border-blue-200 inline-flex items-center gap-1 text-[11px]">
                                      🏢 Business Account
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3">
                                  <span className="inline-block px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-gray-100 text-gray-700">
                                    {pay.paymentMode ? pay.paymentMode.replace(/_/g, ' ') : 'UPI'}
                                  </span>
                                </td>
                                <td className="py-2 px-3 text-gray-600 max-w-[150px] truncate">
                                  {pay.referenceNumber && (
                                    <span className="font-mono font-semibold text-gray-800 block">
                                      {pay.referenceNumber}
                                    </span>
                                  )}
                                  {pay.notes && <span className="text-gray-500 text-[11px] block">{pay.notes}</span>}
                                  {!pay.referenceNumber && !pay.notes && '—'}
                                </td>
                                <td className="py-2 px-3 text-right font-bold text-emerald-700 whitespace-nowrap">
                                  {formatCurrency(pay.amount)}
                                </td>
                                <td className="py-2 px-3 text-right">
                                  <button
                                    onClick={() => {
                                      if (pay._id) {
                                        setDeletePaymentTarget({
                                          purchaseId: activeViewingPurchase._id,
                                          paymentId: pay._id,
                                          amount: pay.amount,
                                          invoiceNo: activeViewingPurchase.vendorInvoiceNumber,
                                        });
                                      }
                                    }}
                                    className="p-1 rounded text-gray-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                                    title="Delete payment entry"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {activeViewingPurchase.notes && (
                  <div className="text-xs text-gray-600 bg-gray-50 p-3 rounded-lg border border-gray-200">
                    <strong>Invoice Notes:</strong> {activeViewingPurchase.notes}
                  </div>
                )}
              </div>
            );
          })()}
        </Modal>
      )}

      {/* Delete Payment Entry Confirmation */}
      <ConfirmDialog
        isOpen={!!deletePaymentTarget}
        title="Delete Payment Entry"
        message={`Delete this payment of ${formatCurrency(deletePaymentTarget?.amount || 0)} against invoice #${deletePaymentTarget?.invoiceNo || ''}? The invoice due balance will increase accordingly.`}
        onConfirm={() => {
          if (deletePaymentTarget && !deletePaymentMut.isPending) {
            deletePaymentMut.mutate({
              purchaseId: deletePaymentTarget.purchaseId,
              paymentId: deletePaymentTarget.paymentId,
            });
          }
        }}
        onCancel={() => {
          if (!deletePaymentMut.isPending) setDeletePaymentTarget(null);
        }}
        confirmText={deletePaymentMut.isPending ? 'Deleting...' : 'Delete Payment'}
        isLoading={deletePaymentMut.isPending}
        isDangerous
      />

      {/* Delete Purchase Confirmation */}
      <ConfirmDialog
        isOpen={!!deleteId}
        title="Delete Stock Purchase"
        message="This will reverse the inventory stock quantities and costs associated with this purchase. Confirm deletion?"
        onConfirm={() => {
          if (deleteId && !deleteMut.isPending) {
            deleteMut.mutate(deleteId);
          }
        }}
        onCancel={() => {
          if (!deleteMut.isPending) setDeleteId(null);
        }}
        confirmText={deleteMut.isPending ? 'Deleting...' : 'Delete'}
        isLoading={deleteMut.isPending}
        isDangerous
      />

      {/* Delete General Payable Confirmation */}
      <ConfirmDialog
        isOpen={!!deletePayableId}
        title="Delete Payable Entry"
        message="Remove this payable entry from your accounts payable ledger? Any batch payments linked to it will become advance credits."
        onConfirm={() => {
          if (deletePayableId && !deletePayableMut.isPending) {
            deletePayableMut.mutate(deletePayableId);
          }
        }}
        onCancel={() => {
          if (!deletePayableMut.isPending) setDeletePayableId(null);
        }}
        confirmText={deletePayableMut.isPending ? 'Deleting...' : 'Delete Payable'}
        isLoading={deletePayableMut.isPending}
        isDangerous
      />

      {/* Delete / Reverse Unified Vendor Payment Confirmation */}
      <ConfirmDialog
        isOpen={!!deleteUnifiedPaymentTarget}
        title="Reverse & Delete Vendor Payment?"
        message={`Delete payment ${deleteUnifiedPaymentTarget?.paymentNumber || ''} of ${formatCurrency(deleteUnifiedPaymentTarget?.amount || 0)} to ${deleteUnifiedPaymentTarget?.vendor?.name || 'vendor'}? All settled bills will reopen as due balances.`}
        onConfirm={() => {
          if (deleteUnifiedPaymentTarget && !deleteUnifiedPaymentMut.isPending) {
            deleteUnifiedPaymentMut.mutate(deleteUnifiedPaymentTarget);
          }
        }}
        onCancel={() => {
          if (!deleteUnifiedPaymentMut.isPending) setDeleteUnifiedPaymentTarget(null);
        }}
        confirmText={deleteUnifiedPaymentMut.isPending ? 'Reversing...' : 'Reverse & Delete'}
        isLoading={deleteUnifiedPaymentMut.isPending}
        isDangerous
      />
    </div>
  );
};

export default StockPurchasesPage;

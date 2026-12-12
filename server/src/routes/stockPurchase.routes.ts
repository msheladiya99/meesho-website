import { Router, Response } from 'express';
import mongoose from 'mongoose';
import { StockPurchase } from '../models/StockPurchase';
import { VendorPayable } from '../models/VendorPayable';
import { VendorPayment } from '../models/VendorPayment';
import { Product } from '../models/Product';
import { StockMovement } from '../models/StockMovement';
import { Expense } from '../models/Expense';
import { Partner } from '../models/Partner';
import { Vendor } from '../models/Vendor';
import { authenticate, requireManagerOrAdmin, enforceAccountAccess, AuthRequest } from '../middleware/auth';
import { createAuditLog } from '../services/audit.service';
import { recordStockMovement, reverseMovementsByReference } from '../services/inventory.service';
import {
  buildAccountFilter,
  buildPayableLedger,
  createPartnerExpenseForVendorPayment,
  deleteUnifiedVendorPayment,
  generateVendorPaymentNumber,
  getAccountingSummaryData,
  listUnifiedVendorPayments,
  recordUnifiedVendorPayment,
} from '../services/payableLedger.service';

const router = Router();
router.use(authenticate);

// Concurrency locks to prevent duplicate submissions from rapid clicks
const activePurchaseLocks = new Set<string>();
const recentPurchaseCreations = new Map<string, number>();

const accountFilter = (accountId?: string, allowedAccounts?: string[]): Record<string, unknown> => {
  if (accountId && accountId !== 'all') {
    return { businessAccount: new mongoose.Types.ObjectId(accountId) };
  }
  if (allowedAccounts && allowedAccounts.length > 0) {
    return { businessAccount: { $in: allowedAccounts.map(id => new mongoose.Types.ObjectId(id)) } };
  }
  return {};
};

export function calculateNextInvoiceNumber(invoices: (string | undefined | null)[]): string {
  const cleanList = invoices
    .map(inv => (typeof inv === 'string' ? inv.trim() : ''))
    .filter(inv => inv.length > 0);

  if (cleanList.length === 0) {
    return '1';
  }

  // 1. Check for pure numbers (with or without leading '#')
  const pureNumericValues: number[] = [];
  for (const inv of cleanList) {
    const stripped = inv.replace(/^#\s*/, '');
    if (/^\d+$/.test(stripped)) {
      pureNumericValues.push(parseInt(stripped, 10));
    }
  }

  if (pureNumericValues.length > 0) {
    const maxVal = Math.max(...pureNumericValues);
    return String(maxVal + 1);
  }

  // 2. Check for alphanumeric patterns ending in digits: e.g. "INV-001", "BILL-197"
  let maxTrailingNum = -1;
  let bestPrefix = '';
  let bestPadLength = 0;

  for (const inv of cleanList) {
    const match = inv.match(/^(.*?)(\d+)$/);
    if (match) {
      const prefix = match[1];
      const digits = match[2];
      const val = parseInt(digits, 10);
      if (val > maxTrailingNum) {
        maxTrailingNum = val;
        bestPrefix = prefix;
        bestPadLength = digits.length;
      }
    }
  }

  if (maxTrailingNum >= 0) {
    const nextVal = maxTrailingNum + 1;
    const padded = String(nextVal).padStart(bestPadLength, '0');
    return `${bestPrefix}${padded}`;
  }

  // 3. Fallback to count + 1
  return String(cleanList.length + 1);
}

// GET /api/stock-purchases
router.get('/', enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { accountId, startDate, endDate, page = '1', limit = '500' } = req.query as Record<string, string>;
    const filter: Record<string, unknown> = { isDeleted: false, ...accountFilter(accountId, req.allowedAccountIds) };
    if (startDate || endDate) {
      filter.purchaseDate = {};
      if (startDate) (filter.purchaseDate as Record<string, unknown>)['$gte'] = new Date(startDate);
      if (endDate) (filter.purchaseDate as Record<string, unknown>)['$lte'] = new Date(endDate + 'T23:59:59.999Z');
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);
    const [purchases, total] = await Promise.all([
      StockPurchase.find(filter)
        .populate('vendor', 'name phone')
        .populate({
          path: 'items.product',
          select: 'name sku category defaultPurchaseCost weightedAvgCost currentStock',
          populate: { path: 'category', select: 'name' }
        })
        .populate('businessAccount', 'name gstin')
        .populate('payments.paidByPartner', 'name upiId')
        .populate('payments.recordedBy', 'name email')
        .sort({ purchaseDate: -1 }).skip(skip).limit(parseInt(limit)),
      StockPurchase.countDocuments(filter),
    ]);
    res.json({ success: true, data: purchases, total });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// GET /api/stock-purchases/accounting-summary
router.get('/accounting-summary', enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { accountId, startDate, endDate } = req.query as Record<string, string>;
    const summary = await getAccountingSummaryData({
      accountId,
      allowedAccounts: req.allowedAccountIds,
      startDate,
      endDate,
    });

    res.json({
      success: true,
      data: summary,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// GET /api/stock-purchases/next-invoice-number
router.get('/next-invoice-number', enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { accountId } = req.query as Record<string, string>;
    const filter: Record<string, unknown> = {
      isDeleted: false,
      ...accountFilter(accountId, req.allowedAccountIds),
    };

    const purchases = await StockPurchase.find(filter)
      .select('vendorInvoiceNumber')
      .lean();

    const invoices = purchases.map(p => p.vendorInvoiceNumber).filter(Boolean) as string[];
    const nextInvoiceNumber = calculateNextInvoiceNumber(invoices);

    res.json({
      success: true,
      data: {
        nextInvoiceNumber,
        totalPurchases: purchases.length,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// GET /api/stock-purchases/payable-ledger
// Master ledger supporting vendorId='all' (all vendors combined) or specific vendorId
router.get('/payable-ledger', enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { accountId, vendorId = 'all', entryType = 'all', startDate, endDate, search } = req.query as Record<string, string>;
    const ledger = await buildPayableLedger({
      accountId,
      allowedAccounts: req.allowedAccountIds,
      vendorId,
      entryType,
      startDate,
      endDate,
      search,
    });
    res.json({ success: true, data: ledger });
  } catch (err) {
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// GET /api/stock-purchases/vendor-payments
// Date-wise log of all payments paid to vendors
router.get('/vendor-payments', enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { accountId, vendorId, startDate, endDate, paidBy, paymentMode, search, page, limit } = req.query as Record<string, string>;
    const result = await listUnifiedVendorPayments({
      accountId,
      allowedAccounts: req.allowedAccountIds,
      vendorId,
      startDate,
      endDate,
      paidBy,
      paymentMode,
      search,
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 25,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// POST /api/stock-purchases/vendor-payments
// Record a payment to a vendor (supports FIFO auto-allocation, specific bills, or on-account advance)
router.post('/vendor-payments', requireManagerOrAdmin, enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const {
      businessAccount,
      accountId,
      vendorId,
      amount,
      paymentDate,
      paymentMode,
      paidBy,
      paidByPartner,
      referenceNumber,
      notes,
      allocationMode,
      selectedBills,
      allowAdvance,
    } = req.body;

    const result = await recordUnifiedVendorPayment({
      businessAccount: businessAccount || accountId,
      allowedAccounts: req.allowedAccountIds,
      vendorId,
      amount,
      paymentDate,
      paymentMode,
      paidBy,
      paidByPartner,
      referenceNumber,
      notes,
      allocationMode: allocationMode || 'fifo',
      selectedBills,
      allowAdvance: allowAdvance !== undefined ? Boolean(allowAdvance) : true,
      userId: req.user?._id?.toString(),
    });

    res.status(201).json({
      success: true,
      message: `Recorded payment of ₹${(result.totalPaid / 100).toFixed(2)}`,
      data: result,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// DELETE /api/stock-purchases/vendor-payments/:paymentId
router.delete('/vendor-payments/:paymentId', requireManagerOrAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await deleteUnifiedVendorPayment(
      req.params.paymentId as string,
      req.user?.allowedAccounts,
      req.user?.role === 'admin',
      req.user?._id?.toString()
    );
    res.json({ success: true, message: 'Vendor payment deleted and bill balances restored' });
  } catch (err) {
    const msg = (err as Error).message || 'Failed to delete payment';
    const status = msg.includes('permitted') ? 403 : msg.includes('not found') ? 404 : 400;
    res.status(status).json({ success: false, message: msg });
  }
});

// GET /api/stock-purchases/payables
// List general (non-stock) VendorPayable bills
router.get('/payables', enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { accountId, vendorId, startDate, endDate, status } = req.query as Record<string, string>;
    const filter: Record<string, unknown> = {
      isDeleted: false,
      ...buildAccountFilter(accountId, req.allowedAccountIds),
    };
    if (vendorId && vendorId !== 'all' && mongoose.Types.ObjectId.isValid(vendorId)) {
      filter.vendor = new mongoose.Types.ObjectId(vendorId);
    }
    if (status && status !== 'all') {
      filter.paymentStatus = status;
    }
    if (startDate || endDate) {
      filter.payableDate = {};
      if (startDate) (filter.payableDate as Record<string, unknown>).$gte = new Date(startDate);
      if (endDate) (filter.payableDate as Record<string, unknown>).$lte = new Date(endDate + 'T23:59:59.999Z');
    }

    const payables = await VendorPayable.find(filter)
      .populate('vendor', 'name phone company')
      .populate('businessAccount', 'name tradeName gstin')
      .populate('payments.paidByPartner', 'name')
      .sort({ payableDate: -1, createdAt: -1 })
      .lean();

    res.json({ success: true, data: payables });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// POST /api/stock-purchases/payables
router.post('/payables', requireManagerOrAdmin, enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { businessAccount, vendor, payableDate, dueDate, billNumber, category, description, totalAmount, paymentStatus, notes } = req.body;
    if (!businessAccount) {
      res.status(400).json({ success: false, message: 'businessAccount is required' });
      return;
    }
    if (!vendor || !mongoose.Types.ObjectId.isValid(vendor)) {
      res.status(400).json({ success: false, message: 'Valid vendor is required' });
      return;
    }
    const numTotal = Math.round(Number(totalAmount));
    if (!numTotal || numTotal <= 0) {
      res.status(400).json({ success: false, message: 'Total payable amount must be greater than 0' });
      return;
    }

    const statusInput = paymentStatus || 'unpaid';
    const paidInitial = statusInput === 'paid' ? numTotal : 0;
    const dueInitial = statusInput === 'paid' ? 0 : numTotal;

    const payable = await VendorPayable.create({
      businessAccount,
      vendor,
      payableDate: payableDate ? new Date(payableDate) : new Date(),
      dueDate: dueDate ? new Date(dueDate) : undefined,
      billNumber: billNumber?.trim() || undefined,
      category: category?.trim() || 'Other Payable',
      description: description?.trim() || category?.trim() || 'Vendor Payable',
      totalAmount: numTotal,
      paidAmount: paidInitial,
      dueAmount: dueInitial,
      paymentStatus: statusInput,
      payments: [],
      notes: notes?.trim() || undefined,
      createdBy: req.user?._id,
    });

    await createAuditLog({
      action: 'CREATE',
      resource: 'VendorPayable',
      resourceId: payable._id.toString(),
      userId: req.user?._id?.toString(),
      details: `${payable.category}: ₹${(numTotal / 100).toFixed(2)}`,
    });

    const populated = await VendorPayable.findById(payable._id)
      .populate('vendor', 'name phone company')
      .populate('businessAccount', 'name tradeName gstin');

    res.status(201).json({ success: true, data: populated });
  } catch (err) {
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// PUT /api/stock-purchases/payables/:payableId
router.put('/payables/:payableId', requireManagerOrAdmin, enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  const payableId = req.params.payableId as string;
  if (!mongoose.Types.ObjectId.isValid(payableId)) {
    res.status(400).json({ success: false, message: 'Invalid payable ID' });
    return;
  }
  try {
    const existing = await VendorPayable.findById(payableId);
    if (!existing || existing.isDeleted) {
      res.status(404).json({ success: false, message: 'Payable record not found' });
      return;
    }
    if (req.user?.role !== 'admin') {
      const accId = (existing.businessAccount as any)?._id?.toString() || existing.businessAccount?.toString();
      if (accId && !req.user?.allowedAccounts?.includes(accId)) {
        res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
        return;
      }
    }

    const { vendor, payableDate, dueDate, billNumber, category, description, totalAmount, paymentStatus, notes } = req.body;
    if (vendor && mongoose.Types.ObjectId.isValid(vendor)) existing.vendor = vendor;
    if (payableDate) existing.payableDate = new Date(payableDate);
    if (dueDate !== undefined) existing.dueDate = dueDate ? new Date(dueDate) : undefined;
    if (billNumber !== undefined) existing.billNumber = billNumber?.trim() || undefined;
    if (category) existing.category = category.trim();
    if (description !== undefined) existing.description = description.trim();
    if (totalAmount !== undefined) {
      const numTotal = Math.round(Number(totalAmount));
      if (!numTotal || numTotal <= 0) {
        res.status(400).json({ success: false, message: 'Total payable amount must be greater than 0' });
        return;
      }
      existing.totalAmount = numTotal;
    }
    if (paymentStatus && (!existing.payments || existing.payments.length === 0)) {
      if (paymentStatus === 'paid') {
        existing.paidAmount = existing.totalAmount;
      } else if (paymentStatus === 'unpaid') {
        existing.paidAmount = 0;
      }
    }
    if (notes !== undefined) existing.notes = notes?.trim() || undefined;

    await existing.save();

    const populated = await VendorPayable.findById(existing._id)
      .populate('vendor', 'name phone company')
      .populate('businessAccount', 'name tradeName gstin')
      .populate('payments.paidByPartner', 'name');

    await createAuditLog({ action: 'UPDATE', resource: 'VendorPayable', resourceId: payableId, userId: req.user?._id?.toString() });
    res.json({ success: true, data: populated });
  } catch (err) {
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// POST /api/stock-purchases/payables/:payableId/payments
router.post('/payables/:payableId/payments', requireManagerOrAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const payableId = req.params.payableId as string;
  if (!mongoose.Types.ObjectId.isValid(payableId)) {
    res.status(400).json({ success: false, message: 'Invalid payable ID' });
    return;
  }
  try {
    const payable = await VendorPayable.findById(payableId).populate('vendor', 'name');
    if (!payable || payable.isDeleted) {
      res.status(404).json({ success: false, message: 'Payable record not found' });
      return;
    }

    if (req.user?.role !== 'admin') {
      const accId = (payable.businessAccount as any)?._id?.toString() || payable.businessAccount?.toString();
      if (accId && !req.user?.allowedAccounts?.includes(accId)) {
        res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
        return;
      }
    }

    const { amount, paymentDate, paymentMode, paidBy, paidByPartner, referenceNumber, notes } = req.body;
    const numAmount = Math.round(Number(amount));
    if (!numAmount || numAmount <= 0) {
      res.status(400).json({ success: false, message: 'Payment amount must be greater than 0' });
      return;
    }

    const currentDue = payable.dueAmount ?? Math.max(0, payable.totalAmount - (payable.paidAmount || 0));
    if (numAmount > currentDue) {
      res.status(400).json({
        success: false,
        message: `Payment amount (₹${(numAmount / 100).toFixed(2)}) exceeds remaining balance due of ₹${(currentDue / 100).toFixed(2)}`,
      });
      return;
    }

    const vendorId = (payable.vendor as any)?._id?.toString() || payable.vendor.toString();
    await recordUnifiedVendorPayment({
      businessAccount: payable.businessAccount.toString(),
      allowedAccounts: req.user?.allowedAccounts,
      vendorId,
      amount: numAmount,
      paymentDate,
      paymentMode,
      paidBy,
      paidByPartner,
      referenceNumber,
      notes,
      allocationMode: 'specific',
      selectedBills: [{ targetType: 'VendorPayable', targetId: payable._id.toString(), amount: numAmount }],
      allowAdvance: false,
      userId: req.user?._id?.toString(),
    });

    const refreshed = await VendorPayable.findById(payable._id)
      .populate('vendor', 'name phone company')
      .populate('businessAccount', 'name tradeName gstin')
      .populate('payments.paidByPartner', 'name');

    res.json({ success: true, data: refreshed, message: 'Payable payment recorded successfully' });
  } catch (err) {
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// DELETE /api/stock-purchases/payables/:payableId
router.delete('/payables/:payableId', requireManagerOrAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const payableId = req.params.payableId as string;
  if (!mongoose.Types.ObjectId.isValid(payableId)) {
    res.status(400).json({ success: false, message: 'Invalid payable ID' });
    return;
  }
  try {
    const payable = await VendorPayable.findById(payableId);
    if (!payable || payable.isDeleted) {
      res.status(404).json({ success: false, message: 'Payable record not found' });
      return;
    }
    if (req.user?.role !== 'admin') {
      const accId = (payable.businessAccount as any)?._id?.toString() || payable.businessAccount?.toString();
      if (accId && !req.user?.allowedAccounts?.includes(accId)) {
        res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
        return;
      }
    }
    payable.isDeleted = true;
    await payable.save();

    // Reclassify any batch payment allocation for this deleted payable as unallocated advance credit
    const affectedBatches = await VendorPayment.find({
      isDeleted: false,
      'allocations.targetId': new mongoose.Types.ObjectId(payableId),
    });
    for (const batch of affectedBatches) {
      batch.allocations = (batch.allocations || []).filter((a) => a.targetId.toString() !== payableId);
      batch.allocatedAmount = batch.allocations.reduce((s, a) => s + a.amount, 0);
      batch.unallocatedAmount = Math.max(0, batch.amount - batch.allocatedAmount);
      await batch.save();
    }

    await createAuditLog({ action: 'DELETE', resource: 'VendorPayable', resourceId: payableId, userId: req.user?._id?.toString() });
    res.json({ success: true, message: 'Payable entry deleted' });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// GET /api/stock-purchases/vendor/:vendorId/ledger
router.get('/vendor/:vendorId/ledger', enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { vendorId } = req.params;
    const { accountId, startDate, endDate, entryType } = req.query as Record<string, string>;

    if (!vendorId || (vendorId !== 'all' && !mongoose.Types.ObjectId.isValid(vendorId as string))) {
      res.status(400).json({ success: false, message: 'Invalid vendor ID' });
      return;
    }

    const ledger = await buildPayableLedger({
      accountId,
      allowedAccounts: req.allowedAccountIds,
      vendorId: vendorId as string,
      entryType: entryType || 'all',
      startDate,
      endDate,
    });

    res.json({ success: true, data: ledger });
  } catch (err) {
    const msg = (err as Error).message || 'Failed to load ledger';
    res.status(msg.includes('not found') ? 404 : 500).json({ success: false, message: msg });
  }
});

// POST /api/stock-purchases/vendor/:vendorId/pay-due
router.post('/vendor/:vendorId/pay-due', requireManagerOrAdmin, enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { vendorId } = req.params;
    const { amount, paymentDate, paymentMode, paidBy, paidByPartner, referenceNumber, notes, businessAccount, allowAdvance } = req.body;
    const { accountId } = req.query as Record<string, string>;

    const result = await recordUnifiedVendorPayment({
      businessAccount: businessAccount || accountId,
      allowedAccounts: req.allowedAccountIds,
      vendorId: vendorId as string,
      amount,
      paymentDate,
      paymentMode,
      paidBy,
      paidByPartner,
      referenceNumber,
      notes,
      allocationMode: 'fifo',
      allowAdvance: allowAdvance !== undefined ? Boolean(allowAdvance) : true,
      userId: req.user?._id?.toString(),
    });

    res.json({
      success: true,
      message: `Successfully paid ₹${(result.totalPaid / 100).toFixed(2)}`,
      data: {
        totalPaid: result.totalPaid,
        allocatedInvoicesCount: result.allocatedInvoicesCount,
        remainingVendorDue: result.remainingVendorDue,
        vendorPayment: result.vendorPayment,
      },
    });
  } catch (err) {
    console.error('Error recording vendor payment:', err);
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// GET /api/stock-purchases/:id
router.get('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const p = await StockPurchase.findById(req.params.id)
      .populate('vendor', 'name phone')
      .populate({
        path: 'items.product',
        select: 'name sku category defaultPurchaseCost weightedAvgCost currentStock',
        populate: { path: 'category', select: 'name' }
      })
      .populate('businessAccount')
      .populate('payments.paidByPartner', 'name upiId')
      .populate('payments.recordedBy', 'name email');
    if (!p || p.isDeleted) { res.status(404).json({ success: false, message: 'Purchase not found' }); return; }

    if (req.user?.role !== 'admin') {
      const purAccId = (p.businessAccount as any)?._id?.toString() || p.businessAccount?.toString();
      if (purAccId && !req.user?.allowedAccounts?.includes(purAccId)) {
        res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
        return;
      }
    }

    res.json({ success: true, data: p });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// POST /api/stock-purchases/:id/payments
router.post('/:id/payments', requireManagerOrAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const purchaseId = req.params.id as string;
  if (!mongoose.Types.ObjectId.isValid(purchaseId)) {
    res.status(400).json({ success: false, message: 'Invalid purchase ID' });
    return;
  }

  try {
    const purchase = await StockPurchase.findById(purchaseId).populate('vendor', 'name');
    if (!purchase || purchase.isDeleted) {
      res.status(404).json({ success: false, message: 'Purchase not found' });
      return;
    }

    if (req.user?.role !== 'admin') {
      const purAccId = (purchase.businessAccount as any)?._id?.toString() || purchase.businessAccount?.toString();
      if (purAccId && !req.user?.allowedAccounts?.includes(purAccId)) {
        res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
        return;
      }
    }

    const { amount, paymentDate, paymentMode, paidBy, paidByPartner, referenceNumber, notes } = req.body;
    const numAmount = Math.round(Number(amount));
    if (!numAmount || numAmount <= 0) {
      res.status(400).json({ success: false, message: 'Payment amount must be greater than 0' });
      return;
    }

    const currentDue = purchase.dueAmount ?? Math.max(0, purchase.totalAmount - (purchase.paidAmount || 0));
    if (numAmount > currentDue) {
      res.status(400).json({
        success: false,
        message: `Payment amount (₹${(numAmount / 100).toFixed(2)}) exceeds remaining balance due of ₹${(currentDue / 100).toFixed(2)}`,
      });
      return;
    }

    const resolvedDate = paymentDate ? new Date(paymentDate) : new Date();
    const isPartnerPaid = (paidBy === 'partner' || Boolean(paidByPartner));
    const vendorName = (purchase.vendor as any)?.name || 'Vendor';
    const vendorIdStr = (purchase.vendor as any)?._id?.toString() || purchase.vendor.toString();
    const invoiceLabel = purchase.vendorInvoiceNumber ? `#${purchase.vendorInvoiceNumber}` : purchase._id.toString().slice(-6);

    let linkedExpenseId: mongoose.Types.ObjectId | undefined;
    if (isPartnerPaid && paidByPartner) {
      linkedExpenseId = await createPartnerExpenseForVendorPayment({
        businessAccount: purchase.businessAccount,
        paidByPartnerId: paidByPartner,
        amount: numAmount,
        paymentDate: resolvedDate,
        description: `Stock Purchase Payment: Inv ${invoiceLabel} (${vendorName})`,
        vendorName,
        paymentMode,
        notes: notes ? `Purchase Payment Note: ${notes}` : `Paid on behalf of business for purchase invoice ${invoiceLabel}`,
        createdBy: req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined,
      });
    }

    const batchId = new mongoose.Types.ObjectId();
    await VendorPayment.create({
      _id: batchId,
      paymentNumber: generateVendorPaymentNumber(resolvedDate),
      businessAccount: purchase.businessAccount,
      vendor: new mongoose.Types.ObjectId(vendorIdStr),
      paymentDate: resolvedDate,
      amount: numAmount,
      allocatedAmount: numAmount,
      unallocatedAmount: 0,
      paidBy: isPartnerPaid ? 'partner' : 'business',
      paidByPartner: (isPartnerPaid && paidByPartner) ? new mongoose.Types.ObjectId(paidByPartner) : undefined,
      paymentMode: paymentMode || 'upi',
      referenceNumber: referenceNumber?.trim() || undefined,
      notes: notes?.trim() || undefined,
      allocations: [
        {
          targetType: 'StockPurchase',
          targetId: purchase._id as mongoose.Types.ObjectId,
          invoiceNumber: purchase.vendorInvoiceNumber || purchase._id.toString().slice(-6),
          amount: numAmount,
        },
      ],
      linkedExpenseId,
      recordedBy: req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined,
    });

    if (!Array.isArray(purchase.payments)) {
      purchase.payments = [];
    }

    purchase.payments.push({
      paymentBatchId: batchId,
      amount: numAmount,
      paymentDate: resolvedDate,
      paidBy: isPartnerPaid ? 'partner' : 'business',
      paymentMode: paymentMode || 'upi',
      paidByPartner: (isPartnerPaid && paidByPartner) ? new mongoose.Types.ObjectId(paidByPartner) : undefined,
      referenceNumber: referenceNumber?.trim() || undefined,
      notes: notes?.trim() || undefined,
      recordedBy: req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined,
      linkedExpenseId,
      createdAt: new Date(),
    });

    await purchase.save();

    await createAuditLog({
      action: 'UPDATE',
      resource: 'StockPurchasePayment',
      resourceId: purchase._id.toString(),
      userId: req.user?._id?.toString(),
    });

    const populated = await StockPurchase.findById(purchase._id)
      .populate('vendor', 'name phone')
      .populate({
        path: 'items.product',
        select: 'name sku category defaultPurchaseCost weightedAvgCost currentStock',
        populate: { path: 'category', select: 'name' },
      })
      .populate('businessAccount', 'name gstin')
      .populate('payments.paidByPartner', 'name upiId')
      .populate('payments.recordedBy', 'name email');

    res.json({ success: true, data: populated, message: 'Payment recorded successfully' });
  } catch (err) {
    console.error('Error recording stock purchase payment:', err);
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// DELETE /api/stock-purchases/:id/payments/:paymentId
router.delete('/:id/payments/:paymentId', requireManagerOrAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const purchaseId = req.params.id as string;
  const paymentId = req.params.paymentId as string;
  if (!purchaseId || !paymentId || !mongoose.Types.ObjectId.isValid(purchaseId) || !mongoose.Types.ObjectId.isValid(paymentId)) {
    res.status(400).json({ success: false, message: 'Invalid ID' });
    return;
  }

  try {
    const purchase = await StockPurchase.findById(purchaseId);
    if (!purchase || purchase.isDeleted) {
      res.status(404).json({ success: false, message: 'Purchase not found' });
      return;
    }

    if (req.user?.role !== 'admin') {
      const purAccId = (purchase.businessAccount as any)?._id?.toString() || purchase.businessAccount?.toString();
      if (purAccId && !req.user?.allowedAccounts?.includes(purAccId)) {
        res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
        return;
      }
    }

    const paymentIndex = (purchase.payments || []).findIndex(
      p => p._id && p._id.toString() === paymentId
    );
    if (paymentIndex === -1) {
      res.status(404).json({ success: false, message: 'Payment entry not found' });
      return;
    }

    const removedPayment = purchase.payments![paymentIndex];

    // Sync parent VendorPayment batch if linked
    if (removedPayment.paymentBatchId) {
      const vp = await VendorPayment.findById(removedPayment.paymentBatchId);
      if (vp && !vp.isDeleted) {
        if ((vp.allocations || []).length <= 1 && (vp.unallocatedAmount || 0) === 0) {
          vp.isDeleted = true;
          if (vp.linkedExpenseId) {
            await Expense.findByIdAndUpdate(vp.linkedExpenseId, { isDeleted: true });
          }
          await vp.save();
        } else {
          vp.allocations = (vp.allocations || []).filter(
            (a) => !(a.targetId.toString() === purchaseId && a.amount === removedPayment.amount)
          );
          vp.allocatedAmount = vp.allocations.reduce((s, a) => s + a.amount, 0);
          vp.unallocatedAmount = Math.max(0, vp.amount - vp.allocatedAmount);
          await vp.save();
        }
      }
    } else if (removedPayment.linkedExpenseId) {
      await Expense.findByIdAndUpdate(removedPayment.linkedExpenseId, { isDeleted: true });
    }

    purchase.payments!.splice(paymentIndex, 1);
    purchase.paidAmount = purchase.payments!.reduce((sum, p) => sum + (p.amount || 0), 0);
    await purchase.save();

    await createAuditLog({
      action: 'DELETE',
      resource: 'StockPurchasePayment',
      resourceId: `${purchaseId}:${paymentId}`,
      userId: req.user?._id?.toString(),
    });

    const populated = await StockPurchase.findById(purchase._id)
      .populate('vendor', 'name phone')
      .populate({
        path: 'items.product',
        select: 'name sku category defaultPurchaseCost weightedAvgCost currentStock',
        populate: { path: 'category', select: 'name' },
      })
      .populate('businessAccount', 'name gstin')
      .populate('payments.paidByPartner', 'name upiId')
      .populate('payments.recordedBy', 'name email');

    res.json({ success: true, data: populated, message: 'Payment entry deleted' });
  } catch (err) {
    console.error('Error deleting stock purchase payment:', err);
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// POST /api/stock-purchases
router.post('/', requireManagerOrAdmin, enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { businessAccount, totalQuantity, purchasePricePerUnit, items, totalAmount } = req.body;
    if (!businessAccount) { res.status(400).json({ success: false, message: 'businessAccount is required' }); return; }

    const parsedQty = Number(totalQuantity) || (Array.isArray(items) ? items.reduce((sum: number, it: any) => sum + (Number(it.quantityPurchased) || 0), 0) : 0);
    if (!parsedQty || parsedQty <= 0) {
      res.status(400).json({ success: false, message: 'Total quantity must be greater than 0' });
      return;
    }

    // Concurrency guard against rapid double clicks on Create
    const createKey = `${req.user?._id}_${businessAccount}_${req.body.vendorInvoiceNumber || ''}_${req.body.vendor || ''}`;
    const lastCreateTime = recentPurchaseCreations.get(createKey);
    if (lastCreateTime && Date.now() - lastCreateTime < 3000) {
      res.status(409).json({ success: false, message: 'Purchase creation already in progress. Please wait a moment.' });
      return;
    }
    recentPurchaseCreations.set(createKey, Date.now());
    if (recentPurchaseCreations.size > 100) {
      const now = Date.now();
      for (const [k, v] of recentPurchaseCreations.entries()) {
        if (now - v > 10000) recentPurchaseCreations.delete(k);
      }
    }

    const calculatedUnitPrice = purchasePricePerUnit !== undefined && purchasePricePerUnit !== null
      ? Number(purchasePricePerUnit)
      : (parsedQty > 0 ? Math.round((Number(totalAmount) || 0) / parsedQty) : 0);

    let assignedInvoiceNumber = req.body.vendorInvoiceNumber?.toString().trim();
    if (!assignedInvoiceNumber) {
      const filter: Record<string, unknown> = {
        isDeleted: false,
        ...accountFilter(businessAccount),
      };
      const allPurchases = await StockPurchase.find(filter).select('vendorInvoiceNumber').lean();
      const existingInvoices = allPurchases.map(p => p.vendorInvoiceNumber).filter(Boolean) as string[];
      assignedInvoiceNumber = calculateNextInvoiceNumber(existingInvoices);
    }

    const paymentStatusInput = req.body.paymentStatus || 'unpaid';
    const totalAmountPaise = Math.round(Number(totalAmount) || (parsedQty * calculatedUnitPrice));
    let paidAmountInitial = 0;
    let dueAmountInitial = totalAmountPaise;

    if (paymentStatusInput === 'paid') {
      paidAmountInitial = totalAmountPaise;
      dueAmountInitial = 0;
    }

    const purchase = await StockPurchase.create({
      ...req.body,
      vendorInvoiceNumber: assignedInvoiceNumber,
      totalQuantity: parsedQty,
      purchasePricePerUnit: calculatedUnitPrice,
      totalAmount: totalAmountPaise,
      paidAmount: paidAmountInitial,
      dueAmount: dueAmountInitial,
      paymentStatus: paymentStatusInput,
      items: Array.isArray(items) ? items : [],
      payments: Array.isArray(req.body.payments) ? req.body.payments : [],
      createdBy: req.user?._id
    });

    // If items with specific products are provided (legacy mode), record per item;
    // Otherwise record direct total quantity warehouse movement
    if (Array.isArray(items) && items.length > 0 && items.some(it => it.product)) {
      for (const item of items) {
        const itemQty = Number(item.quantityPurchased) || 0;
        if (itemQty <= 0) continue;
        const unitCostForMovement = itemQty > 0 ? Math.round((item.totalAmount || (itemQty * item.purchasePricePerUnit)) / itemQty) : item.purchasePricePerUnit;
        await recordStockMovement({
          businessAccount,
          productId: item.product,
          movementType: 'purchase',
          quantity: itemQty,
          unitCost: unitCostForMovement,
          referenceType: 'StockPurchase',
          referenceId: purchase._id.toString(),
          reason: `Stock purchase from vendor`,
          createdBy: req.user?._id?.toString(),
        });
      }
    } else {
      await recordStockMovement({
        businessAccount,
        movementType: 'purchase',
        quantity: parsedQty,
        unitCost: calculatedUnitPrice,
        referenceType: 'StockPurchase',
        referenceId: purchase._id.toString(),
        reason: `Direct stock purchase: ${parsedQty} units`,
        createdBy: req.user?._id?.toString(),
      });
    }

    // Keep active products' purchase cost synchronized with the latest purchase price
    if (calculatedUnitPrice > 0) {
      const activeProducts = await Product.find({ isActive: true });
      for (const prod of activeProducts) {
        const multiplier = (prod.sizeml && prod.sizeml > 50) ? Math.round(prod.sizeml / 50) : 1;
        const syncedCost = calculatedUnitPrice * multiplier;
        await Product.findByIdAndUpdate(prod._id, {
          defaultPurchaseCost: syncedCost,
          weightedAvgCost: syncedCost,
        });
      }
    }

    await createAuditLog({ action: 'CREATE', resource: 'StockPurchase', resourceId: purchase._id.toString(), userId: req.user?._id });
    const populated = await StockPurchase.findById(purchase._id)
      .populate('vendor', 'name phone')
      .populate({
        path: 'items.product',
        select: 'name sku category defaultPurchaseCost weightedAvgCost currentStock',
        populate: { path: 'category', select: 'name' }
      })
      .populate('businessAccount', 'name gstin')
      .populate('payments.paidByPartner', 'name upiId')
      .populate('payments.recordedBy', 'name email');
    res.status(201).json({ success: true, data: populated });
  } catch (err) {
    console.error('Error creating stock purchase:', err);
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// PUT /api/stock-purchases/:id
router.put('/:id', requireManagerOrAdmin, enforceAccountAccess, async (req: AuthRequest, res: Response): Promise<void> => {
  const purchaseId = req.params.id as string;
  if (activePurchaseLocks.has(purchaseId)) {
    res.status(409).json({ success: false, message: 'An update is already in progress for this purchase. Please wait.' });
    return;
  }
  activePurchaseLocks.add(purchaseId);

  try {
    const existing = await StockPurchase.findById(purchaseId);
    if (!existing || existing.isDeleted) { res.status(404).json({ success: false, message: 'Purchase not found' }); return; }

    if (req.user?.role !== 'admin') {
      const purAccId = (existing.businessAccount as any)?._id?.toString() || existing.businessAccount?.toString();
      if (purAccId && !req.user?.allowedAccounts?.includes(purAccId)) {
        res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
        return;
      }
    }

    const { items, totalQuantity, purchasePricePerUnit, purchaseDate, vendor, vendorInvoiceNumber, discount, additionalCosts, taxAmount, totalAmount, paymentStatus, notes } = req.body;
    const parsedQty = Number(totalQuantity) || (Array.isArray(items) ? items.reduce((sum: number, it: any) => sum + (Number(it.quantityPurchased) || 0), 0) : existing.totalQuantity || 0);

    if (!parsedQty || parsedQty <= 0) {
      res.status(400).json({ success: false, message: 'Total quantity must be greater than 0' });
      return;
    }

    const calculatedUnitPrice = purchasePricePerUnit !== undefined && purchasePricePerUnit !== null
      ? Number(purchasePricePerUnit)
      : (parsedQty > 0 ? Math.round((Number(totalAmount) || 0) / parsedQty) : 0);

    // Reverse old movements, then clean up any remaining movements with this referenceId
    await reverseMovementsByReference(purchaseId, req.user?._id?.toString());
    await StockMovement.deleteMany({
      referenceType: 'StockPurchase',
      referenceId: new mongoose.Types.ObjectId(purchaseId),
    });

    existing.totalQuantity = parsedQty;
    existing.purchasePricePerUnit = calculatedUnitPrice;
    existing.items = Array.isArray(items) ? items : [];
    if (purchaseDate) existing.purchaseDate = purchaseDate;
    if (vendor) existing.vendor = vendor;
    if (vendorInvoiceNumber !== undefined) existing.vendorInvoiceNumber = vendorInvoiceNumber;
    existing.discount = Number(discount) || 0;
    existing.additionalCosts = Number(additionalCosts) || 0;
    existing.taxAmount = Number(taxAmount) || 0;
    existing.totalAmount = Number(totalAmount) || 0;
    if (notes !== undefined) existing.notes = notes;

    // Handle payment status update if specified
    if (paymentStatus) {
      existing.paymentStatus = paymentStatus;
      if (paymentStatus === 'paid' && (!existing.payments || existing.payments.length === 0)) {
        existing.paidAmount = existing.totalAmount;
        existing.dueAmount = 0;
      } else if (paymentStatus === 'unpaid' && (!existing.payments || existing.payments.length === 0)) {
        existing.paidAmount = 0;
        existing.dueAmount = existing.totalAmount;
      }
    }

    await existing.save();
    const updated = existing;

    // Re-record stock movements
    if (Array.isArray(items) && items.length > 0 && items.some(it => it.product)) {
      for (const item of items) {
        const itemQty = Number(item.quantityPurchased) || 0;
        if (itemQty <= 0) continue;
        const unitCostForMovement = itemQty > 0 ? Math.round((item.totalAmount || (itemQty * item.purchasePricePerUnit)) / itemQty) : item.purchasePricePerUnit;
        await recordStockMovement({
          businessAccount: updated.businessAccount.toString(),
          productId: item.product.toString(),
          movementType: 'purchase',
          quantity: itemQty,
          unitCost: unitCostForMovement,
          referenceType: 'StockPurchase',
          referenceId: updated._id.toString(),
          reason: 'Stock purchase updated — re-recorded',
          createdBy: req.user?._id?.toString(),
        });
      }
    } else {
      await recordStockMovement({
        businessAccount: updated.businessAccount.toString(),
        movementType: 'purchase',
        quantity: parsedQty,
        unitCost: calculatedUnitPrice,
        referenceType: 'StockPurchase',
        referenceId: updated._id.toString(),
        reason: `Direct stock purchase updated: ${parsedQty} units`,
        createdBy: req.user?._id?.toString(),
      });
    }

    // Keep active products' purchase cost synchronized with the latest purchase price
    if (calculatedUnitPrice > 0) {
      const activeProducts = await Product.find({ isActive: true });
      for (const prod of activeProducts) {
        const multiplier = (prod.sizeml && prod.sizeml > 50) ? Math.round(prod.sizeml / 50) : 1;
        const syncedCost = calculatedUnitPrice * multiplier;
        await Product.findByIdAndUpdate(prod._id, {
          defaultPurchaseCost: syncedCost,
          weightedAvgCost: syncedCost,
        });
      }
    }

    await createAuditLog({ action: 'UPDATE', resource: 'StockPurchase', resourceId: purchaseId, userId: req.user?._id?.toString() });
    const populated = await StockPurchase.findById(updated._id)
      .populate('vendor', 'name phone')
      .populate({
        path: 'items.product',
        select: 'name sku category defaultPurchaseCost weightedAvgCost currentStock',
        populate: { path: 'category', select: 'name' }
      })
      .populate('businessAccount', 'name gstin')
      .populate('payments.paidByPartner', 'name upiId')
      .populate('payments.recordedBy', 'name email');
    res.json({ success: true, data: populated });
  } catch (err) {
    console.error('Update error:', err);
    res.status(400).json({ success: false, message: (err as Error).message });
  } finally {
    activePurchaseLocks.delete(purchaseId);
  }
});

// DELETE /api/stock-purchases/:id
router.delete('/:id', requireManagerOrAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const purchaseId = req.params.id as string;
  if (activePurchaseLocks.has(purchaseId)) {
    res.status(409).json({ success: false, message: 'An operation is already in progress for this purchase.' });
    return;
  }
  activePurchaseLocks.add(purchaseId);

  try {
    const purchase = await StockPurchase.findById(purchaseId);
    if (!purchase || purchase.isDeleted) { res.status(404).json({ success: false, message: 'Purchase not found' }); return; }

    if (req.user?.role !== 'admin') {
      const purAccId = (purchase.businessAccount as any)?._id?.toString() || purchase.businessAccount?.toString();
      if (purAccId && !req.user?.allowedAccounts?.includes(purAccId)) {
        res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
        return;
      }
    }

    await reverseMovementsByReference(purchaseId, req.user?._id?.toString());
    await StockMovement.deleteMany({
      referenceType: 'StockPurchase',
      referenceId: new mongoose.Types.ObjectId(purchaseId),
    });
    await StockPurchase.findByIdAndUpdate(purchaseId, { isDeleted: true });

    // Reclassify any batch payment allocation for this deleted bill as unallocated advance credit
    const affectedBatches = await VendorPayment.find({
      isDeleted: false,
      'allocations.targetId': new mongoose.Types.ObjectId(purchaseId),
    });
    for (const batch of affectedBatches) {
      batch.allocations = (batch.allocations || []).filter((a) => a.targetId.toString() !== purchaseId);
      batch.allocatedAmount = batch.allocations.reduce((s, a) => s + a.amount, 0);
      batch.unallocatedAmount = Math.max(0, batch.amount - batch.allocatedAmount);
      await batch.save();
    }

    await createAuditLog({ action: 'DELETE', resource: 'StockPurchase', resourceId: purchaseId, userId: req.user?._id?.toString() });
    res.json({ success: true, message: 'Purchase deleted and stock reversed' });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  } finally {
    activePurchaseLocks.delete(purchaseId);
  }
});

export default router;

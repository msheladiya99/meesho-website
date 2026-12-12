"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.calculateNextInvoiceNumber = calculateNextInvoiceNumber;
const express_1 = require("express");
const mongoose_1 = __importDefault(require("mongoose"));
const StockPurchase_1 = require("../models/StockPurchase");
const VendorPayable_1 = require("../models/VendorPayable");
const VendorPayment_1 = require("../models/VendorPayment");
const Product_1 = require("../models/Product");
const StockMovement_1 = require("../models/StockMovement");
const Expense_1 = require("../models/Expense");
const auth_1 = require("../middleware/auth");
const audit_service_1 = require("../services/audit.service");
const inventory_service_1 = require("../services/inventory.service");
const payableLedger_service_1 = require("../services/payableLedger.service");
const router = (0, express_1.Router)();
router.use(auth_1.authenticate);
// Concurrency locks to prevent duplicate submissions from rapid clicks
const activePurchaseLocks = new Set();
const recentPurchaseCreations = new Map();
const accountFilter = (accountId, allowedAccounts) => {
    if (accountId && accountId !== 'all') {
        return { businessAccount: new mongoose_1.default.Types.ObjectId(accountId) };
    }
    if (allowedAccounts && allowedAccounts.length > 0) {
        return { businessAccount: { $in: allowedAccounts.map(id => new mongoose_1.default.Types.ObjectId(id)) } };
    }
    return {};
};
function calculateNextInvoiceNumber(invoices) {
    const cleanList = invoices
        .map(inv => (typeof inv === 'string' ? inv.trim() : ''))
        .filter(inv => inv.length > 0);
    if (cleanList.length === 0) {
        return '1';
    }
    // 1. Check for pure numbers (with or without leading '#')
    const pureNumericValues = [];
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
router.get('/', auth_1.enforceAccountAccess, async (req, res) => {
    try {
        const { accountId, startDate, endDate, page = '1', limit = '500' } = req.query;
        const filter = { isDeleted: false, ...accountFilter(accountId, req.allowedAccountIds) };
        if (startDate || endDate) {
            filter.purchaseDate = {};
            if (startDate)
                filter.purchaseDate['$gte'] = new Date(startDate);
            if (endDate)
                filter.purchaseDate['$lte'] = new Date(endDate + 'T23:59:59.999Z');
        }
        const skip = (parseInt(page) - 1) * parseInt(limit);
        const [purchases, total] = await Promise.all([
            StockPurchase_1.StockPurchase.find(filter)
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
            StockPurchase_1.StockPurchase.countDocuments(filter),
        ]);
        res.json({ success: true, data: purchases, total });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});
// GET /api/stock-purchases/accounting-summary
router.get('/accounting-summary', auth_1.enforceAccountAccess, async (req, res) => {
    try {
        const { accountId, startDate, endDate } = req.query;
        const summary = await (0, payableLedger_service_1.getAccountingSummaryData)({
            accountId,
            allowedAccounts: req.allowedAccountIds,
            startDate,
            endDate,
        });
        res.json({
            success: true,
            data: summary,
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});
// GET /api/stock-purchases/next-invoice-number
router.get('/next-invoice-number', auth_1.enforceAccountAccess, async (req, res) => {
    try {
        const { accountId } = req.query;
        const filter = {
            isDeleted: false,
            ...accountFilter(accountId, req.allowedAccountIds),
        };
        const purchases = await StockPurchase_1.StockPurchase.find(filter)
            .select('vendorInvoiceNumber')
            .lean();
        const invoices = purchases.map(p => p.vendorInvoiceNumber).filter(Boolean);
        const nextInvoiceNumber = calculateNextInvoiceNumber(invoices);
        res.json({
            success: true,
            data: {
                nextInvoiceNumber,
                totalPurchases: purchases.length,
            },
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});
// GET /api/stock-purchases/payable-ledger
// Master ledger supporting vendorId='all' (all vendors combined) or specific vendorId
router.get('/payable-ledger', auth_1.enforceAccountAccess, async (req, res) => {
    try {
        const { accountId, vendorId = 'all', entryType = 'all', startDate, endDate, search } = req.query;
        const ledger = await (0, payableLedger_service_1.buildPayableLedger)({
            accountId,
            allowedAccounts: req.allowedAccountIds,
            vendorId,
            entryType,
            startDate,
            endDate,
            search,
        });
        res.json({ success: true, data: ledger });
    }
    catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});
// GET /api/stock-purchases/vendor-payments
// Date-wise log of all payments paid to vendors
router.get('/vendor-payments', auth_1.enforceAccountAccess, async (req, res) => {
    try {
        const { accountId, vendorId, startDate, endDate, paidBy, paymentMode, search, page, limit } = req.query;
        const result = await (0, payableLedger_service_1.listUnifiedVendorPayments)({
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
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});
// POST /api/stock-purchases/vendor-payments
// Record a payment to a vendor (supports FIFO auto-allocation, specific bills, or on-account advance)
router.post('/vendor-payments', auth_1.requireManagerOrAdmin, auth_1.enforceAccountAccess, async (req, res) => {
    try {
        const { businessAccount, accountId, vendorId, amount, paymentDate, paymentMode, paidBy, paidByPartner, referenceNumber, notes, allocationMode, selectedBills, allowAdvance, } = req.body;
        const result = await (0, payableLedger_service_1.recordUnifiedVendorPayment)({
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
    }
    catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});
// DELETE /api/stock-purchases/vendor-payments/:paymentId
router.delete('/vendor-payments/:paymentId', auth_1.requireManagerOrAdmin, async (req, res) => {
    try {
        await (0, payableLedger_service_1.deleteUnifiedVendorPayment)(req.params.paymentId, req.user?.allowedAccounts, req.user?.role === 'admin', req.user?._id?.toString());
        res.json({ success: true, message: 'Vendor payment deleted and bill balances restored' });
    }
    catch (err) {
        const msg = err.message || 'Failed to delete payment';
        const status = msg.includes('permitted') ? 403 : msg.includes('not found') ? 404 : 400;
        res.status(status).json({ success: false, message: msg });
    }
});
// GET /api/stock-purchases/payables
// List general (non-stock) VendorPayable bills
router.get('/payables', auth_1.enforceAccountAccess, async (req, res) => {
    try {
        const { accountId, vendorId, startDate, endDate, status } = req.query;
        const filter = {
            isDeleted: false,
            ...(0, payableLedger_service_1.buildAccountFilter)(accountId, req.allowedAccountIds),
        };
        if (vendorId && vendorId !== 'all' && mongoose_1.default.Types.ObjectId.isValid(vendorId)) {
            filter.vendor = new mongoose_1.default.Types.ObjectId(vendorId);
        }
        if (status && status !== 'all') {
            filter.paymentStatus = status;
        }
        if (startDate || endDate) {
            filter.payableDate = {};
            if (startDate)
                filter.payableDate.$gte = new Date(startDate);
            if (endDate)
                filter.payableDate.$lte = new Date(endDate + 'T23:59:59.999Z');
        }
        const payables = await VendorPayable_1.VendorPayable.find(filter)
            .populate('vendor', 'name phone company')
            .populate('businessAccount', 'name tradeName gstin')
            .populate('payments.paidByPartner', 'name')
            .sort({ payableDate: -1, createdAt: -1 })
            .lean();
        res.json({ success: true, data: payables });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});
// POST /api/stock-purchases/payables
router.post('/payables', auth_1.requireManagerOrAdmin, auth_1.enforceAccountAccess, async (req, res) => {
    try {
        const { businessAccount, vendor, payableDate, dueDate, billNumber, category, description, totalAmount, paymentStatus, notes } = req.body;
        if (!businessAccount) {
            res.status(400).json({ success: false, message: 'businessAccount is required' });
            return;
        }
        if (!vendor || !mongoose_1.default.Types.ObjectId.isValid(vendor)) {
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
        const payable = await VendorPayable_1.VendorPayable.create({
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
        await (0, audit_service_1.createAuditLog)({
            action: 'CREATE',
            resource: 'VendorPayable',
            resourceId: payable._id.toString(),
            userId: req.user?._id?.toString(),
            details: `${payable.category}: ₹${(numTotal / 100).toFixed(2)}`,
        });
        const populated = await VendorPayable_1.VendorPayable.findById(payable._id)
            .populate('vendor', 'name phone company')
            .populate('businessAccount', 'name tradeName gstin');
        res.status(201).json({ success: true, data: populated });
    }
    catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});
// PUT /api/stock-purchases/payables/:payableId
router.put('/payables/:payableId', auth_1.requireManagerOrAdmin, auth_1.enforceAccountAccess, async (req, res) => {
    const payableId = req.params.payableId;
    if (!mongoose_1.default.Types.ObjectId.isValid(payableId)) {
        res.status(400).json({ success: false, message: 'Invalid payable ID' });
        return;
    }
    try {
        const existing = await VendorPayable_1.VendorPayable.findById(payableId);
        if (!existing || existing.isDeleted) {
            res.status(404).json({ success: false, message: 'Payable record not found' });
            return;
        }
        if (req.user?.role !== 'admin') {
            const accId = existing.businessAccount?._id?.toString() || existing.businessAccount?.toString();
            if (accId && !req.user?.allowedAccounts?.includes(accId)) {
                res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
                return;
            }
        }
        const { vendor, payableDate, dueDate, billNumber, category, description, totalAmount, paymentStatus, notes } = req.body;
        if (vendor && mongoose_1.default.Types.ObjectId.isValid(vendor))
            existing.vendor = vendor;
        if (payableDate)
            existing.payableDate = new Date(payableDate);
        if (dueDate !== undefined)
            existing.dueDate = dueDate ? new Date(dueDate) : undefined;
        if (billNumber !== undefined)
            existing.billNumber = billNumber?.trim() || undefined;
        if (category)
            existing.category = category.trim();
        if (description !== undefined)
            existing.description = description.trim();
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
            }
            else if (paymentStatus === 'unpaid') {
                existing.paidAmount = 0;
            }
        }
        if (notes !== undefined)
            existing.notes = notes?.trim() || undefined;
        await existing.save();
        const populated = await VendorPayable_1.VendorPayable.findById(existing._id)
            .populate('vendor', 'name phone company')
            .populate('businessAccount', 'name tradeName gstin')
            .populate('payments.paidByPartner', 'name');
        await (0, audit_service_1.createAuditLog)({ action: 'UPDATE', resource: 'VendorPayable', resourceId: payableId, userId: req.user?._id?.toString() });
        res.json({ success: true, data: populated });
    }
    catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});
// POST /api/stock-purchases/payables/:payableId/payments
router.post('/payables/:payableId/payments', auth_1.requireManagerOrAdmin, async (req, res) => {
    const payableId = req.params.payableId;
    if (!mongoose_1.default.Types.ObjectId.isValid(payableId)) {
        res.status(400).json({ success: false, message: 'Invalid payable ID' });
        return;
    }
    try {
        const payable = await VendorPayable_1.VendorPayable.findById(payableId).populate('vendor', 'name');
        if (!payable || payable.isDeleted) {
            res.status(404).json({ success: false, message: 'Payable record not found' });
            return;
        }
        if (req.user?.role !== 'admin') {
            const accId = payable.businessAccount?._id?.toString() || payable.businessAccount?.toString();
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
        const vendorId = payable.vendor?._id?.toString() || payable.vendor.toString();
        await (0, payableLedger_service_1.recordUnifiedVendorPayment)({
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
        const refreshed = await VendorPayable_1.VendorPayable.findById(payable._id)
            .populate('vendor', 'name phone company')
            .populate('businessAccount', 'name tradeName gstin')
            .populate('payments.paidByPartner', 'name');
        res.json({ success: true, data: refreshed, message: 'Payable payment recorded successfully' });
    }
    catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});
// DELETE /api/stock-purchases/payables/:payableId
router.delete('/payables/:payableId', auth_1.requireManagerOrAdmin, async (req, res) => {
    const payableId = req.params.payableId;
    if (!mongoose_1.default.Types.ObjectId.isValid(payableId)) {
        res.status(400).json({ success: false, message: 'Invalid payable ID' });
        return;
    }
    try {
        const payable = await VendorPayable_1.VendorPayable.findById(payableId);
        if (!payable || payable.isDeleted) {
            res.status(404).json({ success: false, message: 'Payable record not found' });
            return;
        }
        if (req.user?.role !== 'admin') {
            const accId = payable.businessAccount?._id?.toString() || payable.businessAccount?.toString();
            if (accId && !req.user?.allowedAccounts?.includes(accId)) {
                res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
                return;
            }
        }
        payable.isDeleted = true;
        await payable.save();
        // Reclassify any batch payment allocation for this deleted payable as unallocated advance credit
        const affectedBatches = await VendorPayment_1.VendorPayment.find({
            isDeleted: false,
            'allocations.targetId': new mongoose_1.default.Types.ObjectId(payableId),
        });
        for (const batch of affectedBatches) {
            batch.allocations = (batch.allocations || []).filter((a) => a.targetId.toString() !== payableId);
            batch.allocatedAmount = batch.allocations.reduce((s, a) => s + a.amount, 0);
            batch.unallocatedAmount = Math.max(0, batch.amount - batch.allocatedAmount);
            await batch.save();
        }
        await (0, audit_service_1.createAuditLog)({ action: 'DELETE', resource: 'VendorPayable', resourceId: payableId, userId: req.user?._id?.toString() });
        res.json({ success: true, message: 'Payable entry deleted' });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});
// GET /api/stock-purchases/vendor/:vendorId/ledger
router.get('/vendor/:vendorId/ledger', auth_1.enforceAccountAccess, async (req, res) => {
    try {
        const { vendorId } = req.params;
        const { accountId, startDate, endDate, entryType } = req.query;
        if (!vendorId || (vendorId !== 'all' && !mongoose_1.default.Types.ObjectId.isValid(vendorId))) {
            res.status(400).json({ success: false, message: 'Invalid vendor ID' });
            return;
        }
        const ledger = await (0, payableLedger_service_1.buildPayableLedger)({
            accountId,
            allowedAccounts: req.allowedAccountIds,
            vendorId: vendorId,
            entryType: entryType || 'all',
            startDate,
            endDate,
        });
        res.json({ success: true, data: ledger });
    }
    catch (err) {
        const msg = err.message || 'Failed to load ledger';
        res.status(msg.includes('not found') ? 404 : 500).json({ success: false, message: msg });
    }
});
// POST /api/stock-purchases/vendor/:vendorId/pay-due
router.post('/vendor/:vendorId/pay-due', auth_1.requireManagerOrAdmin, auth_1.enforceAccountAccess, async (req, res) => {
    try {
        const { vendorId } = req.params;
        const { amount, paymentDate, paymentMode, paidBy, paidByPartner, referenceNumber, notes, businessAccount, allowAdvance } = req.body;
        const { accountId } = req.query;
        const result = await (0, payableLedger_service_1.recordUnifiedVendorPayment)({
            businessAccount: businessAccount || accountId,
            allowedAccounts: req.allowedAccountIds,
            vendorId: vendorId,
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
    }
    catch (err) {
        console.error('Error recording vendor payment:', err);
        res.status(400).json({ success: false, message: err.message });
    }
});
// GET /api/stock-purchases/:id
router.get('/:id', async (req, res) => {
    try {
        const p = await StockPurchase_1.StockPurchase.findById(req.params.id)
            .populate('vendor', 'name phone')
            .populate({
            path: 'items.product',
            select: 'name sku category defaultPurchaseCost weightedAvgCost currentStock',
            populate: { path: 'category', select: 'name' }
        })
            .populate('businessAccount')
            .populate('payments.paidByPartner', 'name upiId')
            .populate('payments.recordedBy', 'name email');
        if (!p || p.isDeleted) {
            res.status(404).json({ success: false, message: 'Purchase not found' });
            return;
        }
        if (req.user?.role !== 'admin') {
            const purAccId = p.businessAccount?._id?.toString() || p.businessAccount?.toString();
            if (purAccId && !req.user?.allowedAccounts?.includes(purAccId)) {
                res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
                return;
            }
        }
        res.json({ success: true, data: p });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});
// POST /api/stock-purchases/:id/payments
router.post('/:id/payments', auth_1.requireManagerOrAdmin, async (req, res) => {
    const purchaseId = req.params.id;
    if (!mongoose_1.default.Types.ObjectId.isValid(purchaseId)) {
        res.status(400).json({ success: false, message: 'Invalid purchase ID' });
        return;
    }
    try {
        const purchase = await StockPurchase_1.StockPurchase.findById(purchaseId).populate('vendor', 'name');
        if (!purchase || purchase.isDeleted) {
            res.status(404).json({ success: false, message: 'Purchase not found' });
            return;
        }
        if (req.user?.role !== 'admin') {
            const purAccId = purchase.businessAccount?._id?.toString() || purchase.businessAccount?.toString();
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
        const vendorName = purchase.vendor?.name || 'Vendor';
        const vendorIdStr = purchase.vendor?._id?.toString() || purchase.vendor.toString();
        const invoiceLabel = purchase.vendorInvoiceNumber ? `#${purchase.vendorInvoiceNumber}` : purchase._id.toString().slice(-6);
        let linkedExpenseId;
        if (isPartnerPaid && paidByPartner) {
            linkedExpenseId = await (0, payableLedger_service_1.createPartnerExpenseForVendorPayment)({
                businessAccount: purchase.businessAccount,
                paidByPartnerId: paidByPartner,
                amount: numAmount,
                paymentDate: resolvedDate,
                description: `Stock Purchase Payment: Inv ${invoiceLabel} (${vendorName})`,
                vendorName,
                paymentMode,
                notes: notes ? `Purchase Payment Note: ${notes}` : `Paid on behalf of business for purchase invoice ${invoiceLabel}`,
                createdBy: req.user?._id ? new mongoose_1.default.Types.ObjectId(req.user._id) : undefined,
            });
        }
        const batchId = new mongoose_1.default.Types.ObjectId();
        await VendorPayment_1.VendorPayment.create({
            _id: batchId,
            paymentNumber: (0, payableLedger_service_1.generateVendorPaymentNumber)(resolvedDate),
            businessAccount: purchase.businessAccount,
            vendor: new mongoose_1.default.Types.ObjectId(vendorIdStr),
            paymentDate: resolvedDate,
            amount: numAmount,
            allocatedAmount: numAmount,
            unallocatedAmount: 0,
            paidBy: isPartnerPaid ? 'partner' : 'business',
            paidByPartner: (isPartnerPaid && paidByPartner) ? new mongoose_1.default.Types.ObjectId(paidByPartner) : undefined,
            paymentMode: paymentMode || 'upi',
            referenceNumber: referenceNumber?.trim() || undefined,
            notes: notes?.trim() || undefined,
            allocations: [
                {
                    targetType: 'StockPurchase',
                    targetId: purchase._id,
                    invoiceNumber: purchase.vendorInvoiceNumber || purchase._id.toString().slice(-6),
                    amount: numAmount,
                },
            ],
            linkedExpenseId,
            recordedBy: req.user?._id ? new mongoose_1.default.Types.ObjectId(req.user._id) : undefined,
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
            paidByPartner: (isPartnerPaid && paidByPartner) ? new mongoose_1.default.Types.ObjectId(paidByPartner) : undefined,
            referenceNumber: referenceNumber?.trim() || undefined,
            notes: notes?.trim() || undefined,
            recordedBy: req.user?._id ? new mongoose_1.default.Types.ObjectId(req.user._id) : undefined,
            linkedExpenseId,
            createdAt: new Date(),
        });
        await purchase.save();
        await (0, audit_service_1.createAuditLog)({
            action: 'UPDATE',
            resource: 'StockPurchasePayment',
            resourceId: purchase._id.toString(),
            userId: req.user?._id?.toString(),
        });
        const populated = await StockPurchase_1.StockPurchase.findById(purchase._id)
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
    }
    catch (err) {
        console.error('Error recording stock purchase payment:', err);
        res.status(400).json({ success: false, message: err.message });
    }
});
// DELETE /api/stock-purchases/:id/payments/:paymentId
router.delete('/:id/payments/:paymentId', auth_1.requireManagerOrAdmin, async (req, res) => {
    const purchaseId = req.params.id;
    const paymentId = req.params.paymentId;
    if (!purchaseId || !paymentId || !mongoose_1.default.Types.ObjectId.isValid(purchaseId) || !mongoose_1.default.Types.ObjectId.isValid(paymentId)) {
        res.status(400).json({ success: false, message: 'Invalid ID' });
        return;
    }
    try {
        const purchase = await StockPurchase_1.StockPurchase.findById(purchaseId);
        if (!purchase || purchase.isDeleted) {
            res.status(404).json({ success: false, message: 'Purchase not found' });
            return;
        }
        if (req.user?.role !== 'admin') {
            const purAccId = purchase.businessAccount?._id?.toString() || purchase.businessAccount?.toString();
            if (purAccId && !req.user?.allowedAccounts?.includes(purAccId)) {
                res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
                return;
            }
        }
        const paymentIndex = (purchase.payments || []).findIndex(p => p._id && p._id.toString() === paymentId);
        if (paymentIndex === -1) {
            res.status(404).json({ success: false, message: 'Payment entry not found' });
            return;
        }
        const removedPayment = purchase.payments[paymentIndex];
        // Sync parent VendorPayment batch if linked
        if (removedPayment.paymentBatchId) {
            const vp = await VendorPayment_1.VendorPayment.findById(removedPayment.paymentBatchId);
            if (vp && !vp.isDeleted) {
                if ((vp.allocations || []).length <= 1 && (vp.unallocatedAmount || 0) === 0) {
                    vp.isDeleted = true;
                    if (vp.linkedExpenseId) {
                        await Expense_1.Expense.findByIdAndUpdate(vp.linkedExpenseId, { isDeleted: true });
                    }
                    await vp.save();
                }
                else {
                    vp.allocations = (vp.allocations || []).filter((a) => !(a.targetId.toString() === purchaseId && a.amount === removedPayment.amount));
                    vp.allocatedAmount = vp.allocations.reduce((s, a) => s + a.amount, 0);
                    vp.unallocatedAmount = Math.max(0, vp.amount - vp.allocatedAmount);
                    await vp.save();
                }
            }
        }
        else if (removedPayment.linkedExpenseId) {
            await Expense_1.Expense.findByIdAndUpdate(removedPayment.linkedExpenseId, { isDeleted: true });
        }
        purchase.payments.splice(paymentIndex, 1);
        purchase.paidAmount = purchase.payments.reduce((sum, p) => sum + (p.amount || 0), 0);
        await purchase.save();
        await (0, audit_service_1.createAuditLog)({
            action: 'DELETE',
            resource: 'StockPurchasePayment',
            resourceId: `${purchaseId}:${paymentId}`,
            userId: req.user?._id?.toString(),
        });
        const populated = await StockPurchase_1.StockPurchase.findById(purchase._id)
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
    }
    catch (err) {
        console.error('Error deleting stock purchase payment:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});
// POST /api/stock-purchases
router.post('/', auth_1.requireManagerOrAdmin, auth_1.enforceAccountAccess, async (req, res) => {
    try {
        const { businessAccount, totalQuantity, purchasePricePerUnit, items, totalAmount } = req.body;
        if (!businessAccount) {
            res.status(400).json({ success: false, message: 'businessAccount is required' });
            return;
        }
        const parsedQty = Number(totalQuantity) || (Array.isArray(items) ? items.reduce((sum, it) => sum + (Number(it.quantityPurchased) || 0), 0) : 0);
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
                if (now - v > 10000)
                    recentPurchaseCreations.delete(k);
            }
        }
        const calculatedUnitPrice = purchasePricePerUnit !== undefined && purchasePricePerUnit !== null
            ? Number(purchasePricePerUnit)
            : (parsedQty > 0 ? Math.round((Number(totalAmount) || 0) / parsedQty) : 0);
        let assignedInvoiceNumber = req.body.vendorInvoiceNumber?.toString().trim();
        if (!assignedInvoiceNumber) {
            const filter = {
                isDeleted: false,
                ...accountFilter(businessAccount),
            };
            const allPurchases = await StockPurchase_1.StockPurchase.find(filter).select('vendorInvoiceNumber').lean();
            const existingInvoices = allPurchases.map(p => p.vendorInvoiceNumber).filter(Boolean);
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
        const purchase = await StockPurchase_1.StockPurchase.create({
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
                if (itemQty <= 0)
                    continue;
                const unitCostForMovement = itemQty > 0 ? Math.round((item.totalAmount || (itemQty * item.purchasePricePerUnit)) / itemQty) : item.purchasePricePerUnit;
                await (0, inventory_service_1.recordStockMovement)({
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
        }
        else {
            await (0, inventory_service_1.recordStockMovement)({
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
            const activeProducts = await Product_1.Product.find({ isActive: true });
            for (const prod of activeProducts) {
                const multiplier = (prod.sizeml && prod.sizeml > 50) ? Math.round(prod.sizeml / 50) : 1;
                const syncedCost = calculatedUnitPrice * multiplier;
                await Product_1.Product.findByIdAndUpdate(prod._id, {
                    defaultPurchaseCost: syncedCost,
                    weightedAvgCost: syncedCost,
                });
            }
        }
        await (0, audit_service_1.createAuditLog)({ action: 'CREATE', resource: 'StockPurchase', resourceId: purchase._id.toString(), userId: req.user?._id });
        const populated = await StockPurchase_1.StockPurchase.findById(purchase._id)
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
    }
    catch (err) {
        console.error('Error creating stock purchase:', err);
        res.status(400).json({ success: false, message: err.message });
    }
});
// PUT /api/stock-purchases/:id
router.put('/:id', auth_1.requireManagerOrAdmin, auth_1.enforceAccountAccess, async (req, res) => {
    const purchaseId = req.params.id;
    if (activePurchaseLocks.has(purchaseId)) {
        res.status(409).json({ success: false, message: 'An update is already in progress for this purchase. Please wait.' });
        return;
    }
    activePurchaseLocks.add(purchaseId);
    try {
        const existing = await StockPurchase_1.StockPurchase.findById(purchaseId);
        if (!existing || existing.isDeleted) {
            res.status(404).json({ success: false, message: 'Purchase not found' });
            return;
        }
        if (req.user?.role !== 'admin') {
            const purAccId = existing.businessAccount?._id?.toString() || existing.businessAccount?.toString();
            if (purAccId && !req.user?.allowedAccounts?.includes(purAccId)) {
                res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
                return;
            }
        }
        const { items, totalQuantity, purchasePricePerUnit, purchaseDate, vendor, vendorInvoiceNumber, discount, additionalCosts, taxAmount, totalAmount, paymentStatus, notes } = req.body;
        const parsedQty = Number(totalQuantity) || (Array.isArray(items) ? items.reduce((sum, it) => sum + (Number(it.quantityPurchased) || 0), 0) : existing.totalQuantity || 0);
        if (!parsedQty || parsedQty <= 0) {
            res.status(400).json({ success: false, message: 'Total quantity must be greater than 0' });
            return;
        }
        const calculatedUnitPrice = purchasePricePerUnit !== undefined && purchasePricePerUnit !== null
            ? Number(purchasePricePerUnit)
            : (parsedQty > 0 ? Math.round((Number(totalAmount) || 0) / parsedQty) : 0);
        // Reverse old movements, then clean up any remaining movements with this referenceId
        await (0, inventory_service_1.reverseMovementsByReference)(purchaseId, req.user?._id?.toString());
        await StockMovement_1.StockMovement.deleteMany({
            referenceType: 'StockPurchase',
            referenceId: new mongoose_1.default.Types.ObjectId(purchaseId),
        });
        existing.totalQuantity = parsedQty;
        existing.purchasePricePerUnit = calculatedUnitPrice;
        existing.items = Array.isArray(items) ? items : [];
        if (purchaseDate)
            existing.purchaseDate = purchaseDate;
        if (vendor)
            existing.vendor = vendor;
        if (vendorInvoiceNumber !== undefined)
            existing.vendorInvoiceNumber = vendorInvoiceNumber;
        existing.discount = Number(discount) || 0;
        existing.additionalCosts = Number(additionalCosts) || 0;
        existing.taxAmount = Number(taxAmount) || 0;
        existing.totalAmount = Number(totalAmount) || 0;
        if (notes !== undefined)
            existing.notes = notes;
        // Handle payment status update if specified
        if (paymentStatus) {
            existing.paymentStatus = paymentStatus;
            if (paymentStatus === 'paid' && (!existing.payments || existing.payments.length === 0)) {
                existing.paidAmount = existing.totalAmount;
                existing.dueAmount = 0;
            }
            else if (paymentStatus === 'unpaid' && (!existing.payments || existing.payments.length === 0)) {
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
                if (itemQty <= 0)
                    continue;
                const unitCostForMovement = itemQty > 0 ? Math.round((item.totalAmount || (itemQty * item.purchasePricePerUnit)) / itemQty) : item.purchasePricePerUnit;
                await (0, inventory_service_1.recordStockMovement)({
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
        }
        else {
            await (0, inventory_service_1.recordStockMovement)({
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
            const activeProducts = await Product_1.Product.find({ isActive: true });
            for (const prod of activeProducts) {
                const multiplier = (prod.sizeml && prod.sizeml > 50) ? Math.round(prod.sizeml / 50) : 1;
                const syncedCost = calculatedUnitPrice * multiplier;
                await Product_1.Product.findByIdAndUpdate(prod._id, {
                    defaultPurchaseCost: syncedCost,
                    weightedAvgCost: syncedCost,
                });
            }
        }
        await (0, audit_service_1.createAuditLog)({ action: 'UPDATE', resource: 'StockPurchase', resourceId: purchaseId, userId: req.user?._id?.toString() });
        const populated = await StockPurchase_1.StockPurchase.findById(updated._id)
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
    }
    catch (err) {
        console.error('Update error:', err);
        res.status(400).json({ success: false, message: err.message });
    }
    finally {
        activePurchaseLocks.delete(purchaseId);
    }
});
// DELETE /api/stock-purchases/:id
router.delete('/:id', auth_1.requireManagerOrAdmin, async (req, res) => {
    const purchaseId = req.params.id;
    if (activePurchaseLocks.has(purchaseId)) {
        res.status(409).json({ success: false, message: 'An operation is already in progress for this purchase.' });
        return;
    }
    activePurchaseLocks.add(purchaseId);
    try {
        const purchase = await StockPurchase_1.StockPurchase.findById(purchaseId);
        if (!purchase || purchase.isDeleted) {
            res.status(404).json({ success: false, message: 'Purchase not found' });
            return;
        }
        if (req.user?.role !== 'admin') {
            const purAccId = purchase.businessAccount?._id?.toString() || purchase.businessAccount?.toString();
            if (purAccId && !req.user?.allowedAccounts?.includes(purAccId)) {
                res.status(403).json({ success: false, message: 'Access to this account is not permitted' });
                return;
            }
        }
        await (0, inventory_service_1.reverseMovementsByReference)(purchaseId, req.user?._id?.toString());
        await StockMovement_1.StockMovement.deleteMany({
            referenceType: 'StockPurchase',
            referenceId: new mongoose_1.default.Types.ObjectId(purchaseId),
        });
        await StockPurchase_1.StockPurchase.findByIdAndUpdate(purchaseId, { isDeleted: true });
        // Reclassify any batch payment allocation for this deleted bill as unallocated advance credit
        const affectedBatches = await VendorPayment_1.VendorPayment.find({
            isDeleted: false,
            'allocations.targetId': new mongoose_1.default.Types.ObjectId(purchaseId),
        });
        for (const batch of affectedBatches) {
            batch.allocations = (batch.allocations || []).filter((a) => a.targetId.toString() !== purchaseId);
            batch.allocatedAmount = batch.allocations.reduce((s, a) => s + a.amount, 0);
            batch.unallocatedAmount = Math.max(0, batch.amount - batch.allocatedAmount);
            await batch.save();
        }
        await (0, audit_service_1.createAuditLog)({ action: 'DELETE', resource: 'StockPurchase', resourceId: purchaseId, userId: req.user?._id?.toString() });
        res.json({ success: true, message: 'Purchase deleted and stock reversed' });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
    finally {
        activePurchaseLocks.delete(purchaseId);
    }
});
exports.default = router;
//# sourceMappingURL=stockPurchase.routes.js.map
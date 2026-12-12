"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getAccountingSummaryData = exports.buildPayableLedger = exports.listUnifiedVendorPayments = exports.deleteUnifiedVendorPayment = exports.recordUnifiedVendorPayment = exports.createPartnerExpenseForVendorPayment = exports.ensureLegacyPaymentsConsolidated = exports.consolidateLegacyVendorPayments = exports.stripLegacyPartNote = exports.generateVendorPaymentNumber = exports.buildAccountFilter = void 0;
const mongoose_1 = __importDefault(require("mongoose"));
const StockPurchase_1 = require("../models/StockPurchase");
const VendorPayable_1 = require("../models/VendorPayable");
const VendorPayment_1 = require("../models/VendorPayment");
const BusinessAccount_1 = require("../models/BusinessAccount");
const Expense_1 = require("../models/Expense");
const Partner_1 = require("../models/Partner");
const Vendor_1 = require("../models/Vendor");
const audit_service_1 = require("./audit.service");
const buildAccountFilter = (accountId, allowedAccounts) => {
    if (accountId && accountId !== 'all' && mongoose_1.default.Types.ObjectId.isValid(accountId)) {
        return { businessAccount: new mongoose_1.default.Types.ObjectId(accountId) };
    }
    if (allowedAccounts && allowedAccounts.length > 0) {
        return { businessAccount: { $in: allowedAccounts.map((id) => new mongoose_1.default.Types.ObjectId(id)) } };
    }
    return {};
};
exports.buildAccountFilter = buildAccountFilter;
const generateVendorPaymentNumber = (paymentDate) => {
    const d = paymentDate ? new Date(paymentDate) : new Date();
    const dateStr = (isNaN(d.getTime()) ? new Date() : d).toISOString().slice(0, 10).replace(/-/g, '');
    const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
    return `VPAY-${dateStr}-${rand}`;
};
exports.generateVendorPaymentNumber = generateVendorPaymentNumber;
/**
 * Strip legacy auto-generated "(Part of ₹X vendor payment)" suffix so notes read cleanly.
 */
const stripLegacyPartNote = (rawNote) => {
    const noteStr = (rawNote || '').trim();
    if (!noteStr)
        return { cleanNote: '', partTotalPaise: 0 };
    const match = noteStr.match(/^(.*?)\s*\(Part of ₹\s*([\d,]+(?:\.\d+)?)\s*vendor payment\)\s*$/i);
    if (match) {
        const parsedRupees = parseFloat(match[2].replace(/,/g, ''));
        const partTotalPaise = !isNaN(parsedRupees) && parsedRupees > 0 ? Math.round(parsedRupees * 100) : 0;
        return { cleanNote: match[1].trim(), partTotalPaise };
    }
    return { cleanNote: noteStr, partTotalPaise: 0 };
};
exports.stripLegacyPartNote = stripLegacyPartNote;
let legacyConsolidationPromise = null;
let lastLegacyCheckAt = 0;
/**
 * One-time / idempotent consolidation of historical per-bill split payment slices
 * (created before VendorPayment batches existed) into unified VendorPayment records.
 */
const consolidateLegacyVendorPayments = async () => {
    const [hasUnbatchedSp, hasUnbatchedVp] = await Promise.all([
        StockPurchase_1.StockPurchase.exists({
            isDeleted: false,
            'payments.0': { $exists: true },
            payments: { $elemMatch: { $or: [{ paymentBatchId: { $exists: false } }, { paymentBatchId: null }] } },
        }),
        VendorPayable_1.VendorPayable.exists({
            isDeleted: false,
            'payments.0': { $exists: true },
            payments: { $elemMatch: { $or: [{ paymentBatchId: { $exists: false } }, { paymentBatchId: null }] } },
        }),
    ]);
    if (!hasUnbatchedSp && !hasUnbatchedVp)
        return 0;
    const [stockPurchases, generalPayables] = await Promise.all([
        StockPurchase_1.StockPurchase.find({
            isDeleted: false,
            'payments.0': { $exists: true },
            payments: { $elemMatch: { $or: [{ paymentBatchId: { $exists: false } }, { paymentBatchId: null }] } },
        }).lean(),
        VendorPayable_1.VendorPayable.find({
            isDeleted: false,
            'payments.0': { $exists: true },
            payments: { $elemMatch: { $or: [{ paymentBatchId: { $exists: false } }, { paymentBatchId: null }] } },
        }).lean(),
    ]);
    const slices = [];
    const collectFromDoc = (targetType, doc, invNo) => {
        if (!doc.businessAccount || !doc.vendor || !Array.isArray(doc.payments))
            return;
        for (const pay of doc.payments) {
            if (pay.paymentBatchId || !pay._id || !pay.amount || pay.amount <= 0)
                continue;
            const pDate = pay.paymentDate ? new Date(pay.paymentDate) : new Date(doc.purchaseDate || doc.payableDate || Date.now());
            const { cleanNote, partTotalPaise } = (0, exports.stripLegacyPartNote)(pay.notes);
            slices.push({
                targetType,
                docId: new mongoose_1.default.Types.ObjectId(doc._id.toString()),
                businessAccountId: new mongoose_1.default.Types.ObjectId(doc.businessAccount.toString()),
                vendorId: new mongoose_1.default.Types.ObjectId(doc.vendor.toString()),
                invoiceNumber: invNo,
                payId: new mongoose_1.default.Types.ObjectId(pay._id.toString()),
                amount: pay.amount,
                paymentDate: pDate,
                paymentDay: pDate.toISOString().slice(0, 10),
                paidBy: pay.paidBy || (pay.paidByPartner ? 'partner' : 'business'),
                paidByPartnerId: pay.paidByPartner ? new mongoose_1.default.Types.ObjectId(pay.paidByPartner.toString()) : undefined,
                paymentMode: pay.paymentMode || 'upi',
                referenceNumber: pay.referenceNumber?.trim() || undefined,
                rawNotes: pay.notes?.trim() || undefined,
                cleanNote,
                partTotalPaise,
                linkedExpenseId: pay.linkedExpenseId ? new mongoose_1.default.Types.ObjectId(pay.linkedExpenseId.toString()) : undefined,
                recordedBy: pay.recordedBy ? new mongoose_1.default.Types.ObjectId(pay.recordedBy.toString()) : undefined,
                createdMs: pay.createdAt ? new Date(pay.createdAt).getTime() : 0,
            });
        }
    };
    for (const sp of stockPurchases) {
        collectFromDoc('StockPurchase', sp, sp.vendorInvoiceNumber || sp._id.toString().slice(-6));
    }
    for (const vp of generalPayables) {
        collectFromDoc('VendorPayable', vp, vp.billNumber || vp._id.toString().slice(-6));
    }
    if (slices.length === 0)
        return 0;
    // Bucket slices by matching attributes, then split into discrete HTTP batches by timestamp window / target sum
    const attributeBuckets = new Map();
    for (const s of slices) {
        const key = s.linkedExpenseId
            ? `EXP:${s.linkedExpenseId.toString()}`
            : [
                s.businessAccountId.toString(),
                s.vendorId.toString(),
                s.paymentDay,
                s.paidBy,
                s.paidByPartnerId?.toString() || '',
                s.paymentMode,
                (s.referenceNumber || '').toLowerCase(),
                s.cleanNote.toLowerCase(),
                s.partTotalPaise,
            ].join('|');
        const arr = attributeBuckets.get(key) || [];
        arr.push(s);
        attributeBuckets.set(key, arr);
    }
    const batches = [];
    for (const groupSlices of attributeBuckets.values()) {
        groupSlices.sort((a, b) => a.createdMs - b.createdMs);
        if (groupSlices[0].linkedExpenseId) {
            batches.push(groupSlices);
            continue;
        }
        let currentBatch = [];
        let currentSum = 0;
        for (const slice of groupSlices) {
            if (currentBatch.length === 0) {
                currentBatch.push(slice);
                currentSum = slice.amount;
                continue;
            }
            const prev = currentBatch[currentBatch.length - 1];
            const timeDiff = slice.createdMs > 0 && prev.createdMs > 0 ? slice.createdMs - prev.createdMs : Number.MAX_SAFE_INTEGER;
            const maxWindow = slice.partTotalPaise > 0 ? 60000 : 30000;
            const exceedsTarget = slice.partTotalPaise > 0 && currentSum + slice.amount > slice.partTotalPaise;
            if (timeDiff <= maxWindow && !exceedsTarget) {
                currentBatch.push(slice);
                currentSum += slice.amount;
            }
            else {
                batches.push(currentBatch);
                currentBatch = [slice];
                currentSum = slice.amount;
            }
        }
        if (currentBatch.length > 0)
            batches.push(currentBatch);
    }
    let createdCount = 0;
    for (const batchSlices of batches) {
        const first = batchSlices[0];
        const totalAmount = batchSlices.reduce((sum, s) => sum + s.amount, 0);
        if (totalAmount <= 0)
            continue;
        const batchId = new mongoose_1.default.Types.ObjectId();
        const paymentNumber = (0, exports.generateVendorPaymentNumber)(first.paymentDate);
        // Preserve meaningful user note, removing generic fallback if empty
        const cleanNote = first.cleanNote && first.cleanNote !== 'Vendor Due Payment' ? first.cleanNote : undefined;
        await VendorPayment_1.VendorPayment.create({
            _id: batchId,
            paymentNumber,
            businessAccount: first.businessAccountId,
            vendor: first.vendorId,
            paymentDate: first.paymentDate,
            amount: totalAmount,
            allocatedAmount: totalAmount,
            unallocatedAmount: 0,
            paidBy: first.paidBy,
            paidByPartner: first.paidByPartnerId,
            paymentMode: first.paymentMode,
            referenceNumber: first.referenceNumber,
            notes: cleanNote,
            allocations: batchSlices.map((s) => ({
                targetType: s.targetType,
                targetId: s.docId,
                invoiceNumber: s.invoiceNumber,
                amount: s.amount,
            })),
            linkedExpenseId: first.linkedExpenseId,
            recordedBy: first.recordedBy,
        });
        for (const slice of batchSlices) {
            const targetModel = (slice.targetType === 'StockPurchase' ? StockPurchase_1.StockPurchase : VendorPayable_1.VendorPayable);
            await targetModel.updateOne({ _id: slice.docId, 'payments._id': slice.payId }, {
                $set: {
                    'payments.$.paymentBatchId': batchId,
                    ...(cleanNote ? { 'payments.$.notes': cleanNote } : {}),
                },
            });
        }
        createdCount++;
    }
    return createdCount;
};
exports.consolidateLegacyVendorPayments = consolidateLegacyVendorPayments;
const ensureLegacyPaymentsConsolidated = async () => {
    const now = Date.now();
    if (now - lastLegacyCheckAt < 60000)
        return;
    if (!legacyConsolidationPromise) {
        legacyConsolidationPromise = (0, exports.consolidateLegacyVendorPayments)()
            .then(() => {
            lastLegacyCheckAt = Date.now();
        })
            .catch((err) => {
            console.error('Error consolidating legacy vendor payments:', err);
        })
            .finally(() => {
            legacyConsolidationPromise = null;
        });
    }
    await legacyConsolidationPromise;
};
exports.ensureLegacyPaymentsConsolidated = ensureLegacyPaymentsConsolidated;
/**
 * Create a single consolidated Partner Expense record when a partner pays a vendor bill or lump-sum out-of-pocket.
 */
const createPartnerExpenseForVendorPayment = async (params) => {
    const { businessAccount, paidByPartnerId, amount, paymentDate, description, vendorName, paymentMode, notes, createdBy, } = params;
    if (!paidByPartnerId || !mongoose_1.default.Types.ObjectId.isValid(paidByPartnerId))
        return undefined;
    const partner = await Partner_1.Partner.findById(paidByPartnerId);
    if (!partner || !partner.isActive)
        return undefined;
    const activePartners = await Partner_1.Partner.find({ isActive: true }).sort({ createdAt: 1 });
    const count = activePartners.length || 1;
    const splitAmount = Math.floor(amount / count);
    const remainder = amount - splitAmount * count;
    const allocations = activePartners.map((p, idx) => ({
        partner: p._id,
        amount: splitAmount + (idx === 0 ? remainder : 0),
        percent: Math.round((100 / count) * 100) / 100,
    }));
    const expense = await Expense_1.Expense.create({
        businessAccount,
        expenseDate: paymentDate,
        category: 'Stock Purchase',
        description,
        amount,
        paidBy: 'partner',
        paidByPartner: partner._id,
        allocationMethod: 'equal',
        allocations,
        vendor: vendorName,
        paymentMethod: paymentMode ? paymentMode.replace(/_/g, ' ') : 'Partner Out of Pocket',
        notes: notes || `Paid on behalf of business for vendor ${vendorName}`,
        createdBy,
    });
    return expense._id;
};
exports.createPartnerExpenseForVendorPayment = createPartnerExpenseForVendorPayment;
/**
 * Record a unified Vendor Payment (single invoice, lump-sum FIFO across bills, specific bills, or on-account advance).
 */
const recordUnifiedVendorPayment = async (params) => {
    const { businessAccount, allowedAccounts, vendorId, amount, paymentDate, paymentMode = 'upi', paidBy = 'business', paidByPartner, referenceNumber, notes, allocationMode = 'fifo', selectedBills = [], allowAdvance = true, userId, } = params;
    if (!vendorId || !mongoose_1.default.Types.ObjectId.isValid(vendorId)) {
        throw new Error('Invalid vendor ID');
    }
    const numAmount = Math.round(Number(amount));
    if (!numAmount || numAmount <= 0) {
        throw new Error('Payment amount must be greater than 0');
    }
    const vendor = await Vendor_1.Vendor.findById(vendorId);
    if (!vendor) {
        throw new Error('Vendor not found');
    }
    const accFilter = (0, exports.buildAccountFilter)(businessAccount, allowedAccounts);
    // Fetch all unpaid bills (StockPurchases + VendorPayables) for this vendor & account scope
    const [unpaidStockPurchases, unpaidGeneralPayables] = await Promise.all([
        StockPurchase_1.StockPurchase.find({
            vendor: new mongoose_1.default.Types.ObjectId(vendorId),
            isDeleted: false,
            paymentStatus: { $ne: 'paid' },
            ...accFilter,
        }).sort({ purchaseDate: 1 }),
        VendorPayable_1.VendorPayable.find({
            vendor: new mongoose_1.default.Types.ObjectId(vendorId),
            isDeleted: false,
            paymentStatus: { $ne: 'paid' },
            ...accFilter,
        }).sort({ payableDate: 1 }),
    ]);
    const openBills = [];
    for (const sp of unpaidStockPurchases) {
        const pPaid = sp.paidAmount ?? (sp.paymentStatus === 'paid' ? sp.totalAmount : 0);
        const pDue = sp.dueAmount ?? Math.max(0, (sp.totalAmount || 0) - pPaid);
        if (pDue > 0) {
            openBills.push({
                targetType: 'StockPurchase',
                doc: sp,
                date: sp.purchaseDate,
                invoiceNumber: sp.vendorInvoiceNumber || sp._id.toString().slice(-6),
                dueAmount: pDue,
            });
        }
    }
    for (const vp of unpaidGeneralPayables) {
        const pPaid = vp.paidAmount ?? (vp.paymentStatus === 'paid' ? vp.totalAmount : 0);
        const pDue = vp.dueAmount ?? Math.max(0, (vp.totalAmount || 0) - pPaid);
        if (pDue > 0) {
            openBills.push({
                targetType: 'VendorPayable',
                doc: vp,
                date: vp.payableDate,
                invoiceNumber: vp.billNumber || vp._id.toString().slice(-6),
                dueAmount: pDue,
            });
        }
    }
    // Sort FIFO chronologically oldest first
    openBills.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    const totalDue = openBills.reduce((sum, b) => sum + b.dueAmount, 0);
    if (!allowAdvance && allocationMode !== 'advance' && totalDue === 0) {
        throw new Error('No pending due balance found for this vendor');
    }
    if (!allowAdvance && allocationMode !== 'advance' && numAmount > totalDue) {
        throw new Error(`Payment amount (₹${(numAmount / 100).toFixed(2)}) exceeds total outstanding balance of ₹${(totalDue / 100).toFixed(2)}`);
    }
    // Resolve Business Account ObjectId
    let resolvedBusinessAccountId;
    if (businessAccount && businessAccount !== 'all' && mongoose_1.default.Types.ObjectId.isValid(businessAccount)) {
        resolvedBusinessAccountId = new mongoose_1.default.Types.ObjectId(businessAccount);
    }
    else if (openBills.length > 0 && openBills[0].doc.businessAccount) {
        resolvedBusinessAccountId = new mongoose_1.default.Types.ObjectId(openBills[0].doc.businessAccount.toString());
    }
    else if (allowedAccounts && allowedAccounts.length > 0) {
        resolvedBusinessAccountId = new mongoose_1.default.Types.ObjectId(allowedAccounts[0]);
    }
    else {
        const firstAccount = await BusinessAccount_1.BusinessAccount.findOne({ isActive: true }).select('_id').lean();
        if (firstAccount)
            resolvedBusinessAccountId = new mongoose_1.default.Types.ObjectId(firstAccount._id.toString());
    }
    if (!resolvedBusinessAccountId) {
        throw new Error('Please select a Business Account (GSTIN) for this payment');
    }
    const resolvedDate = paymentDate ? new Date(paymentDate) : new Date();
    const isPartnerPaid = paidBy === 'partner' || Boolean(paidByPartner);
    const paymentBatchObjectId = new mongoose_1.default.Types.ObjectId();
    // Create partner expense entry once for the full amount
    let linkedExpenseId;
    if (isPartnerPaid && paidByPartner) {
        linkedExpenseId = await (0, exports.createPartnerExpenseForVendorPayment)({
            businessAccount: resolvedBusinessAccountId,
            paidByPartnerId: paidByPartner,
            amount: numAmount,
            paymentDate: resolvedDate,
            description: `Vendor Payment: ${vendor.name}`,
            vendorName: vendor.name,
            paymentMode,
            notes: notes ? `Vendor Payment Note: ${notes}` : `Paid on behalf of business for vendor ${vendor.name}`,
            createdBy: userId ? new mongoose_1.default.Types.ObjectId(userId) : undefined,
        });
    }
    let remainingToApply = numAmount;
    const allocations = [];
    const modifiedBillKeys = new Set();
    const applyToBill = async (candidate, sliceAmount) => {
        if (sliceAmount <= 0)
            return;
        const key = `${candidate.targetType}:${candidate.doc._id.toString()}`;
        if (!Array.isArray(candidate.doc.payments)) {
            candidate.doc.payments = [];
        }
        candidate.doc.payments.push({
            paymentBatchId: paymentBatchObjectId,
            amount: sliceAmount,
            paymentDate: resolvedDate,
            paidBy: isPartnerPaid ? 'partner' : 'business',
            paymentMode,
            paidByPartner: isPartnerPaid && paidByPartner ? new mongoose_1.default.Types.ObjectId(paidByPartner) : undefined,
            referenceNumber: referenceNumber?.trim() || undefined,
            notes: notes ? notes.trim() : `Vendor Payment`,
            recordedBy: userId && mongoose_1.default.Types.ObjectId.isValid(userId) ? new mongoose_1.default.Types.ObjectId(userId) : undefined,
            linkedExpenseId,
            createdAt: new Date(),
        });
        await candidate.doc.save();
        modifiedBillKeys.add(key);
        allocations.push({
            targetType: candidate.targetType,
            targetId: candidate.doc._id,
            invoiceNumber: candidate.invoiceNumber,
            amount: sliceAmount,
        });
    };
    if (allocationMode === 'specific' && Array.isArray(selectedBills) && selectedBills.length > 0) {
        const candidateMap = new Map();
        for (const c of openBills) {
            candidateMap.set(`${c.targetType}:${c.doc._id.toString()}`, c);
        }
        for (const reqBill of selectedBills) {
            if (remainingToApply <= 0)
                break;
            const cand = candidateMap.get(`${reqBill.targetType}:${reqBill.targetId}`);
            if (!cand)
                continue;
            const desired = reqBill.amount && reqBill.amount > 0 ? reqBill.amount : cand.dueAmount;
            const slice = Math.min(remainingToApply, cand.dueAmount, desired);
            if (slice > 0) {
                remainingToApply -= slice;
                await applyToBill(cand, slice);
            }
        }
    }
    else if (allocationMode !== 'advance') {
        for (const cand of openBills) {
            if (remainingToApply <= 0)
                break;
            const slice = Math.min(remainingToApply, cand.dueAmount);
            if (slice > 0) {
                remainingToApply -= slice;
                await applyToBill(cand, slice);
            }
        }
    }
    const allocatedAmount = numAmount - remainingToApply;
    const unallocatedAmount = remainingToApply;
    const paymentNumber = (0, exports.generateVendorPaymentNumber)(resolvedDate);
    const vendorPayment = await VendorPayment_1.VendorPayment.create({
        _id: paymentBatchObjectId,
        paymentNumber,
        businessAccount: resolvedBusinessAccountId,
        vendor: new mongoose_1.default.Types.ObjectId(vendorId),
        paymentDate: resolvedDate,
        amount: numAmount,
        allocatedAmount,
        unallocatedAmount,
        paidBy: isPartnerPaid ? 'partner' : 'business',
        paidByPartner: isPartnerPaid && paidByPartner ? new mongoose_1.default.Types.ObjectId(paidByPartner) : undefined,
        paymentMode,
        referenceNumber: referenceNumber?.trim() || undefined,
        notes: notes?.trim() || undefined,
        allocations,
        linkedExpenseId,
        recordedBy: userId && mongoose_1.default.Types.ObjectId.isValid(userId) ? new mongoose_1.default.Types.ObjectId(userId) : undefined,
    });
    await (0, audit_service_1.createAuditLog)({
        action: 'CREATE',
        resource: 'VendorPayment',
        resourceId: vendorPayment._id.toString(),
        userId,
        details: `Paid ₹${(numAmount / 100).toFixed(2)} to ${vendor.name} (${paymentNumber})`,
    });
    const populated = await VendorPayment_1.VendorPayment.findById(vendorPayment._id)
        .populate('vendor', 'name phone company')
        .populate('businessAccount', 'name tradeName gstin')
        .populate('paidByPartner', 'name')
        .populate('recordedBy', 'name email');
    return {
        vendorPayment: populated,
        totalPaid: numAmount,
        allocatedAmount,
        unallocatedAmount,
        allocatedInvoicesCount: modifiedBillKeys.size,
        remainingVendorDue: Math.max(0, totalDue - allocatedAmount),
    };
};
exports.recordUnifiedVendorPayment = recordUnifiedVendorPayment;
/**
 * Delete / reverse a unified VendorPayment and restore all linked bill due balances.
 */
const deleteUnifiedVendorPayment = async (paymentId, allowedAccounts, isAdmin, userId) => {
    if (!mongoose_1.default.Types.ObjectId.isValid(paymentId)) {
        throw new Error('Invalid payment ID');
    }
    const vp = await VendorPayment_1.VendorPayment.findById(paymentId);
    if (!vp || vp.isDeleted) {
        throw new Error('Payment record not found');
    }
    if (!isAdmin && allowedAccounts) {
        const accId = vp.businessAccount?.toString();
        if (accId && !allowedAccounts.includes(accId)) {
            throw new Error('Access to this account is not permitted');
        }
    }
    const batchObjId = vp._id;
    // Soft-delete linked partner expense if any
    if (vp.linkedExpenseId) {
        await Expense_1.Expense.findByIdAndUpdate(vp.linkedExpenseId, { isDeleted: true });
    }
    // Pull sub-payments with paymentBatchId from StockPurchase bills
    const linkedPurchases = await StockPurchase_1.StockPurchase.find({
        'payments.paymentBatchId': batchObjId,
    });
    for (const purchase of linkedPurchases) {
        purchase.payments = (purchase.payments || []).filter((p) => !p.paymentBatchId || p.paymentBatchId.toString() !== batchObjId.toString());
        purchase.paidAmount = purchase.payments.reduce((sum, p) => sum + (p.amount || 0), 0);
        await purchase.save();
    }
    // Pull sub-payments with paymentBatchId from VendorPayable bills
    const linkedPayables = await VendorPayable_1.VendorPayable.find({
        'payments.paymentBatchId': batchObjId,
    });
    for (const payable of linkedPayables) {
        payable.payments = (payable.payments || []).filter((p) => !p.paymentBatchId || p.paymentBatchId.toString() !== batchObjId.toString());
        payable.paidAmount = payable.payments.reduce((sum, p) => sum + (p.amount || 0), 0);
        await payable.save();
    }
    vp.isDeleted = true;
    await vp.save();
    await (0, audit_service_1.createAuditLog)({
        action: 'DELETE',
        resource: 'VendorPayment',
        resourceId: paymentId,
        userId,
        details: `Reversed vendor payment ${vp.paymentNumber} (₹${(vp.amount / 100).toFixed(2)})`,
    });
    return vp;
};
exports.deleteUnifiedVendorPayment = deleteUnifiedVendorPayment;
/**
 * List ALL Vendor Payments made by Date (merges first-class VendorPayment + legacy embedded bill payments).
 */
const listUnifiedVendorPayments = async (params) => {
    const { accountId, allowedAccounts, vendorId, startDate, endDate, paidBy, paymentMode, search, page = 1, limit = 25, } = params;
    await (0, exports.ensureLegacyPaymentsConsolidated)();
    const accFilter = (0, exports.buildAccountFilter)(accountId, allowedAccounts);
    const vendorFilter = vendorId && vendorId !== 'all' && mongoose_1.default.Types.ObjectId.isValid(vendorId)
        ? { vendor: new mongoose_1.default.Types.ObjectId(vendorId) }
        : {};
    const vpDateFilter = {};
    if (startDate || endDate) {
        vpDateFilter.paymentDate = {};
        if (startDate)
            vpDateFilter.paymentDate.$gte = new Date(startDate);
        if (endDate)
            vpDateFilter.paymentDate.$lte = new Date(endDate + 'T23:59:59.999Z');
    }
    const [vendorPayments, stockPurchases, generalPayables] = await Promise.all([
        VendorPayment_1.VendorPayment.find({
            isDeleted: false,
            ...accFilter,
            ...vendorFilter,
            ...vpDateFilter,
        })
            .populate('vendor', 'name phone company')
            .populate('businessAccount', 'name tradeName gstin')
            .populate('paidByPartner', 'name')
            .sort({ paymentDate: -1, createdAt: -1 })
            .lean(),
        StockPurchase_1.StockPurchase.find({
            isDeleted: false,
            ...accFilter,
            ...vendorFilter,
        })
            .populate('vendor', 'name phone company')
            .populate('businessAccount', 'name tradeName gstin')
            .populate('payments.paidByPartner', 'name')
            .lean(),
        VendorPayable_1.VendorPayable.find({
            isDeleted: false,
            ...accFilter,
            ...vendorFilter,
        })
            .populate('vendor', 'name phone company')
            .populate('businessAccount', 'name tradeName gstin')
            .populate('payments.paidByPartner', 'name')
            .lean(),
    ]);
    const items = [];
    for (const vp of vendorPayments) {
        const vObj = vp.vendor;
        const bObj = vp.businessAccount;
        const pObj = vp.paidByPartner;
        const cleanNote = (0, exports.stripLegacyPartNote)(vp.notes).cleanNote;
        items.push({
            _id: vp._id.toString(),
            paymentNumber: vp.paymentNumber,
            source: 'vendor_payment',
            canDelete: true,
            paymentDate: new Date(vp.paymentDate).toISOString(),
            amount: vp.amount,
            allocatedAmount: vp.allocatedAmount || 0,
            unallocatedAmount: vp.unallocatedAmount || 0,
            vendor: vObj ? { _id: vObj._id.toString(), name: vObj.name, phone: vObj.phone, company: vObj.company } : null,
            businessAccount: bObj ? { _id: bObj._id.toString(), name: bObj.tradeName || bObj.name, gstin: bObj.gstin } : null,
            paidBy: vp.paidBy || 'business',
            paidByPartner: pObj ? { _id: pObj._id.toString(), name: pObj.name } : null,
            paymentMode: vp.paymentMode || 'upi',
            referenceNumber: vp.referenceNumber,
            notes: cleanNote && cleanNote !== 'Vendor Due Payment' ? cleanNote : undefined,
            allocations: (vp.allocations || []).map((a) => ({
                targetType: a.targetType,
                targetId: a.targetId.toString(),
                invoiceNumber: a.invoiceNumber,
                amount: a.amount,
            })),
        });
    }
    const startMs = startDate ? new Date(startDate).getTime() : null;
    const endMs = endDate ? new Date(endDate + 'T23:59:59.999Z').getTime() : null;
    const inDateRange = (d) => {
        const t = new Date(d).getTime();
        if (startMs && t < startMs)
            return false;
        if (endMs && t > endMs)
            return false;
        return true;
    };
    // Legacy unbatched payments + implicit direct-paid bills from StockPurchase
    for (const sp of stockPurchases) {
        const vObj = sp.vendor;
        const bObj = sp.businessAccount;
        const invNo = sp.vendorInvoiceNumber || sp._id.toString().slice(-6);
        const paymentsArr = Array.isArray(sp.payments) ? sp.payments : [];
        const embeddedSum = paymentsArr.reduce((s, pay) => s + (pay.amount || 0), 0);
        for (const pay of paymentsArr) {
            if (pay.paymentBatchId)
                continue; // Represented cleanly by parent VendorPayment
            if (!inDateRange(pay.paymentDate))
                continue;
            const pObj = pay.paidByPartner;
            items.push({
                _id: `legacy_sp_${sp._id}_${pay._id}`,
                paymentNumber: `INV-#${invNo}`,
                source: 'legacy_bill_payment',
                canDelete: true,
                paymentDate: new Date(pay.paymentDate).toISOString(),
                amount: pay.amount,
                allocatedAmount: pay.amount,
                unallocatedAmount: 0,
                vendor: vObj ? { _id: vObj._id.toString(), name: vObj.name, phone: vObj.phone, company: vObj.company } : null,
                businessAccount: bObj ? { _id: bObj._id.toString(), name: bObj.tradeName || bObj.name, gstin: bObj.gstin } : null,
                paidBy: pay.paidBy || (pay.paidByPartner ? 'partner' : 'business'),
                paidByPartner: pObj ? { _id: pObj._id.toString(), name: pObj.name } : null,
                paymentMode: pay.paymentMode || 'upi',
                referenceNumber: pay.referenceNumber,
                notes: pay.notes || `Payment for Invoice #${invNo}`,
                allocations: [
                    {
                        targetType: 'StockPurchase',
                        targetId: sp._id.toString(),
                        invoiceNumber: invNo,
                        amount: pay.amount,
                    },
                ],
                purchaseId: sp._id.toString(),
                embeddedPaymentId: pay._id?.toString(),
            });
        }
        const recordedPaid = sp.paidAmount !== undefined ? sp.paidAmount : sp.paymentStatus === 'paid' ? sp.totalAmount : 0;
        if (recordedPaid > embeddedSum && inDateRange(sp.purchaseDate)) {
            const implicitPaid = recordedPaid - embeddedSum;
            items.push({
                _id: `direct_sp_${sp._id}`,
                paymentNumber: `BILL-#${invNo}`,
                source: 'direct_bill_paid',
                canDelete: false,
                paymentDate: new Date(sp.purchaseDate).toISOString(),
                amount: implicitPaid,
                allocatedAmount: implicitPaid,
                unallocatedAmount: 0,
                vendor: vObj ? { _id: vObj._id.toString(), name: vObj.name, phone: vObj.phone, company: vObj.company } : null,
                businessAccount: bObj ? { _id: bObj._id.toString(), name: bObj.tradeName || bObj.name, gstin: bObj.gstin } : null,
                paidBy: 'business',
                paidByPartner: null,
                paymentMode: 'upi',
                notes: `Marked Paid directly on Bill #${invNo}`,
                allocations: [
                    {
                        targetType: 'StockPurchase',
                        targetId: sp._id.toString(),
                        invoiceNumber: invNo,
                        amount: implicitPaid,
                    },
                ],
                purchaseId: sp._id.toString(),
            });
        }
    }
    // Legacy unbatched payments + implicit direct-paid from VendorPayable
    for (const vp of generalPayables) {
        const vObj = vp.vendor;
        const bObj = vp.businessAccount;
        const billNo = vp.billNumber || vp._id.toString().slice(-6);
        const paymentsArr = Array.isArray(vp.payments) ? vp.payments : [];
        const embeddedSum = paymentsArr.reduce((s, pay) => s + (pay.amount || 0), 0);
        for (const pay of paymentsArr) {
            if (pay.paymentBatchId)
                continue;
            if (!inDateRange(pay.paymentDate))
                continue;
            const pObj = pay.paidByPartner;
            items.push({
                _id: `legacy_vp_${vp._id}_${pay._id}`,
                paymentNumber: `PAY-#${billNo}`,
                source: 'legacy_bill_payment',
                canDelete: false,
                paymentDate: new Date(pay.paymentDate).toISOString(),
                amount: pay.amount,
                allocatedAmount: pay.amount,
                unallocatedAmount: 0,
                vendor: vObj ? { _id: vObj._id.toString(), name: vObj.name, phone: vObj.phone, company: vObj.company } : null,
                businessAccount: bObj ? { _id: bObj._id.toString(), name: bObj.tradeName || bObj.name, gstin: bObj.gstin } : null,
                paidBy: pay.paidBy || (pay.paidByPartner ? 'partner' : 'business'),
                paidByPartner: pObj ? { _id: pObj._id.toString(), name: pObj.name } : null,
                paymentMode: pay.paymentMode || 'upi',
                referenceNumber: pay.referenceNumber,
                notes: pay.notes || `Payment for Payable #${billNo}`,
                allocations: [
                    {
                        targetType: 'VendorPayable',
                        targetId: vp._id.toString(),
                        invoiceNumber: billNo,
                        amount: pay.amount,
                    },
                ],
            });
        }
        const recordedPaid = vp.paidAmount !== undefined ? vp.paidAmount : vp.paymentStatus === 'paid' ? vp.totalAmount : 0;
        if (recordedPaid > embeddedSum && inDateRange(vp.payableDate)) {
            const implicitPaid = recordedPaid - embeddedSum;
            items.push({
                _id: `direct_vp_${vp._id}`,
                paymentNumber: `PAYABLE-#${billNo}`,
                source: 'direct_bill_paid',
                canDelete: false,
                paymentDate: new Date(vp.payableDate).toISOString(),
                amount: implicitPaid,
                allocatedAmount: implicitPaid,
                unallocatedAmount: 0,
                vendor: vObj ? { _id: vObj._id.toString(), name: vObj.name, phone: vObj.phone, company: vObj.company } : null,
                businessAccount: bObj ? { _id: bObj._id.toString(), name: bObj.tradeName || bObj.name, gstin: bObj.gstin } : null,
                paidBy: 'business',
                paidByPartner: null,
                paymentMode: 'upi',
                notes: `Marked Paid directly on Payable #${billNo}`,
                allocations: [
                    {
                        targetType: 'VendorPayable',
                        targetId: vp._id.toString(),
                        invoiceNumber: billNo,
                        amount: implicitPaid,
                    },
                ],
            });
        }
    }
    // Apply extra filters
    let filtered = items;
    if (paidBy && paidBy !== 'all') {
        filtered = filtered.filter((item) => item.paidBy === paidBy);
    }
    if (paymentMode && paymentMode !== 'all') {
        filtered = filtered.filter((item) => item.paymentMode === paymentMode);
    }
    if (search && search.trim()) {
        const q = search.trim().toLowerCase();
        filtered = filtered.filter((item) => (item.vendor?.name || '').toLowerCase().includes(q) ||
            (item.paymentNumber || '').toLowerCase().includes(q) ||
            (item.referenceNumber || '').toLowerCase().includes(q) ||
            (item.notes || '').toLowerCase().includes(q) ||
            (item.paidByPartner?.name || '').toLowerCase().includes(q) ||
            item.allocations.some((a) => (a.invoiceNumber || '').toLowerCase().includes(q)));
    }
    filtered.sort((a, b) => new Date(b.paymentDate).getTime() - new Date(a.paymentDate).getTime());
    const totalPaidAmount = filtered.reduce((sum, i) => sum + i.amount, 0);
    const businessPaidAmount = filtered
        .filter((i) => i.paidBy !== 'partner')
        .reduce((sum, i) => sum + i.amount, 0);
    const partnerPaidAmount = filtered
        .filter((i) => i.paidBy === 'partner')
        .reduce((sum, i) => sum + i.amount, 0);
    const total = filtered.length;
    const skip = (Math.max(1, page) - 1) * limit;
    const paginated = filtered.slice(skip, skip + limit);
    return {
        payments: paginated,
        pagination: {
            page: Math.max(1, page),
            limit,
            total,
            pages: Math.max(1, Math.ceil(total / limit)),
        },
        summary: {
            totalPaidAmount,
            businessPaidAmount,
            partnerPaidAmount,
            paymentCount: total,
        },
    };
};
exports.listUnifiedVendorPayments = listUnifiedVendorPayments;
/**
 * Build unified chronological Accounts Payable Ledger (Khaata) for EITHER a single vendor OR ALL vendors combined.
 */
const buildPayableLedger = async (params) => {
    const { accountId, allowedAccounts, vendorId = 'all', entryType = 'all', startDate, endDate, search } = params;
    await (0, exports.ensureLegacyPaymentsConsolidated)();
    const isSingleVendor = vendorId !== 'all' && mongoose_1.default.Types.ObjectId.isValid(vendorId);
    let singleVendorDoc = null;
    if (isSingleVendor) {
        singleVendorDoc = await Vendor_1.Vendor.findById(vendorId).lean();
        if (!singleVendorDoc) {
            throw new Error('Vendor not found');
        }
    }
    const accFilter = (0, exports.buildAccountFilter)(accountId, allowedAccounts);
    const vFilter = isSingleVendor ? { vendor: new mongoose_1.default.Types.ObjectId(vendorId) } : {};
    // Query ALL transactions without date filter first so Opening Balance and cross-month payments are exact
    const [stockPurchases, generalPayables, vendorPayments] = await Promise.all([
        StockPurchase_1.StockPurchase.find({
            isDeleted: false,
            ...accFilter,
            ...vFilter,
        })
            .populate('vendor', 'name phone company')
            .populate('payments.paidByPartner', 'name upiId')
            .sort({ purchaseDate: 1 })
            .lean(),
        VendorPayable_1.VendorPayable.find({
            isDeleted: false,
            ...accFilter,
            ...vFilter,
        })
            .populate('vendor', 'name phone company')
            .populate('payments.paidByPartner', 'name upiId')
            .sort({ payableDate: 1 })
            .lean(),
        VendorPayment_1.VendorPayment.find({
            isDeleted: false,
            ...accFilter,
            ...vFilter,
        })
            .populate('vendor', 'name phone company')
            .populate('paidByPartner', 'name upiId')
            .sort({ paymentDate: 1 })
            .lean(),
    ]);
    const rawEntries = [];
    // 1. Stock Purchase Debits + legacy/implicit credits
    for (const p of stockPurchases) {
        const vObj = p.vendor;
        const vId = vObj?._id ? vObj._id.toString() : p.vendor?.toString();
        const vName = vObj?.name || 'Vendor';
        const invNo = p.vendorInvoiceNumber || p._id.toString().slice(-6);
        const pQty = p.totalQuantity ||
            (Array.isArray(p.items) ? p.items.reduce((s, it) => s + (it.quantityPurchased || 0), 0) : 0);
        rawEntries.push({
            id: `bill_${p._id}`,
            date: new Date(p.purchaseDate).toISOString(),
            type: 'debit',
            entryType: 'purchase',
            vendorId: vId,
            vendorName: vName,
            invoiceNumber: invNo,
            description: `Stock Purchase Bill #${invNo} (${pQty} units)`,
            debit: p.totalAmount || 0,
            credit: 0,
            runningBalance: 0,
            purchaseId: p._id.toString(),
            notes: p.notes,
        });
        const paymentsArr = Array.isArray(p.payments) ? p.payments : [];
        const embeddedSum = paymentsArr.reduce((s, pay) => s + (pay.amount || 0), 0);
        for (const pay of paymentsArr) {
            if (pay.paymentBatchId)
                continue; // Consolidated in VendorPayment below
            rawEntries.push({
                id: `pay_legacy_${p._id}_${pay._id || Math.random()}`,
                date: new Date(pay.paymentDate).toISOString(),
                type: 'credit',
                entryType: 'payment',
                vendorId: vId,
                vendorName: vName,
                invoiceNumber: invNo,
                description: `Payment for Invoice #${invNo}`,
                debit: 0,
                credit: pay.amount,
                runningBalance: 0,
                paidBy: pay.paidBy || (pay.paidByPartner ? 'partner' : 'business'),
                paymentMode: pay.paymentMode,
                paidByPartner: pay.paidByPartner,
                referenceNumber: pay.referenceNumber,
                notes: pay.notes,
                purchaseId: p._id.toString(),
                paymentId: pay._id?.toString(),
            });
        }
        const recordedPaid = p.paidAmount !== undefined ? p.paidAmount : p.paymentStatus === 'paid' ? p.totalAmount : 0;
        if (recordedPaid > embeddedSum) {
            rawEntries.push({
                id: `pay_direct_${p._id}`,
                date: new Date(p.purchaseDate).toISOString(),
                type: 'credit',
                entryType: 'payment',
                vendorId: vId,
                vendorName: vName,
                invoiceNumber: invNo,
                description: `Direct Bill Payment (#${invNo} marked Paid at entry)`,
                debit: 0,
                credit: recordedPaid - embeddedSum,
                runningBalance: 0,
                paidBy: 'business',
                paymentMode: 'upi',
                purchaseId: p._id.toString(),
            });
        }
    }
    // 2. General VendorPayable Debits + legacy/implicit credits
    for (const vp of generalPayables) {
        const vObj = vp.vendor;
        const vId = vObj?._id ? vObj._id.toString() : vp.vendor?.toString();
        const vName = vObj?.name || 'Vendor';
        const billNo = vp.billNumber || vp._id.toString().slice(-6);
        rawEntries.push({
            id: `payable_${vp._id}`,
            date: new Date(vp.payableDate).toISOString(),
            type: 'debit',
            entryType: 'payable',
            vendorId: vId,
            vendorName: vName,
            invoiceNumber: billNo,
            category: vp.category,
            description: `${vp.category}: ${vp.description}${vp.billNumber ? ` (#${vp.billNumber})` : ''}`,
            debit: vp.totalAmount || 0,
            credit: 0,
            runningBalance: 0,
            payableId: vp._id.toString(),
            notes: vp.notes,
        });
        const paymentsArr = Array.isArray(vp.payments) ? vp.payments : [];
        const embeddedSum = paymentsArr.reduce((s, pay) => s + (pay.amount || 0), 0);
        for (const pay of paymentsArr) {
            if (pay.paymentBatchId)
                continue;
            rawEntries.push({
                id: `pay_vp_legacy_${vp._id}_${pay._id || Math.random()}`,
                date: new Date(pay.paymentDate).toISOString(),
                type: 'credit',
                entryType: 'payment',
                vendorId: vId,
                vendorName: vName,
                invoiceNumber: billNo,
                description: `Payment for ${vp.category} (#${billNo})`,
                debit: 0,
                credit: pay.amount,
                runningBalance: 0,
                paidBy: pay.paidBy || (pay.paidByPartner ? 'partner' : 'business'),
                paymentMode: pay.paymentMode,
                paidByPartner: pay.paidByPartner,
                referenceNumber: pay.referenceNumber,
                notes: pay.notes,
                payableId: vp._id.toString(),
                paymentId: pay._id?.toString(),
            });
        }
        const recordedPaid = vp.paidAmount !== undefined ? vp.paidAmount : vp.paymentStatus === 'paid' ? vp.totalAmount : 0;
        if (recordedPaid > embeddedSum) {
            rawEntries.push({
                id: `pay_vp_direct_${vp._id}`,
                date: new Date(vp.payableDate).toISOString(),
                type: 'credit',
                entryType: 'payment',
                vendorId: vId,
                vendorName: vName,
                invoiceNumber: billNo,
                description: `Direct Payable Settled (${vp.description})`,
                debit: 0,
                credit: recordedPaid - embeddedSum,
                runningBalance: 0,
                paidBy: 'business',
                paymentMode: 'upi',
                payableId: vp._id.toString(),
            });
        }
    }
    // 3. Consolidated VendorPayment Credits (e.g., ₹5,000 or ₹10,000 paid on a date)
    for (const vp of vendorPayments) {
        const vObj = vp.vendor;
        const vId = vObj?._id ? vObj._id.toString() : vp.vendor?.toString();
        const vName = vObj?.name || 'Vendor';
        const cleanNote = (0, exports.stripLegacyPartNote)(vp.notes).cleanNote;
        const desc = vp.allocatedAmount === 0 && vp.unallocatedAmount > 0
            ? `Advance / On-Account Payment to ${vName}`
            : `Vendor Payment Paid — ${vName}`;
        rawEntries.push({
            id: `vpay_${vp._id}`,
            date: new Date(vp.paymentDate).toISOString(),
            type: 'credit',
            entryType: 'payment',
            vendorId: vId,
            vendorName: vName,
            paymentNumber: vp.paymentNumber,
            invoiceNumber: vp.paymentNumber,
            description: desc,
            debit: 0,
            credit: vp.amount,
            runningBalance: 0,
            paidBy: vp.paidBy || (vp.paidByPartner ? 'partner' : 'business'),
            paymentMode: vp.paymentMode,
            paidByPartner: vp.paidByPartner,
            referenceNumber: vp.referenceNumber,
            notes: cleanNote && cleanNote !== 'Vendor Due Payment' ? cleanNote : undefined,
            vendorPaymentId: vp._id.toString(),
            allocations: (vp.allocations || []).map((a) => ({
                targetType: a.targetType,
                targetId: a.targetId.toString(),
                invoiceNumber: a.invoiceNumber,
                amount: a.amount,
            })),
            unallocatedAmount: vp.unallocatedAmount || 0,
        });
    }
    // Sort chronologically ascending
    rawEntries.sort((a, b) => {
        const tA = new Date(a.date).getTime();
        const tB = new Date(b.date).getTime();
        if (tA !== tB)
            return tA - tB;
        if (a.type === 'debit' && b.type === 'credit')
            return -1;
        if (a.type === 'credit' && b.type === 'debit')
            return 1;
        return 0;
    });
    const startMs = startDate ? new Date(startDate).getTime() : null;
    const endMs = endDate ? new Date(endDate + 'T23:59:59.999Z').getTime() : null;
    let openingDebit = 0;
    let openingCredit = 0;
    let allTimeDebit = 0;
    let allTimeCredit = 0;
    let periodDebit = 0;
    let periodCredit = 0;
    let runningBalance = 0;
    const periodEntries = [];
    for (const entry of rawEntries) {
        const t = new Date(entry.date).getTime();
        allTimeDebit += entry.debit;
        allTimeCredit += entry.credit;
        if (startMs && t < startMs) {
            openingDebit += entry.debit;
            openingCredit += entry.credit;
            runningBalance += entry.debit - entry.credit;
            continue;
        }
        if (endMs && t > endMs) {
            continue;
        }
        periodDebit += entry.debit;
        periodCredit += entry.credit;
        runningBalance += entry.debit - entry.credit;
        entry.runningBalance = runningBalance;
        periodEntries.push(entry);
    }
    const openingBalance = openingDebit - openingCredit;
    // Optional display filter on type & search (does NOT distort true runningBalance or closingBalance)
    let displayEntries = periodEntries;
    if (entryType === 'debit') {
        displayEntries = displayEntries.filter((e) => e.type === 'debit');
    }
    else if (entryType === 'credit') {
        displayEntries = displayEntries.filter((e) => e.type === 'credit');
    }
    if (search && search.trim()) {
        const q = search.trim().toLowerCase();
        displayEntries = displayEntries.filter((e) => (e.vendorName || '').toLowerCase().includes(q) ||
            (e.description || '').toLowerCase().includes(q) ||
            (e.invoiceNumber || '').toLowerCase().includes(q) ||
            (e.referenceNumber || '').toLowerCase().includes(q) ||
            (e.notes || '').toLowerCase().includes(q));
    }
    return {
        vendor: singleVendorDoc
            ? {
                _id: singleVendorDoc._id,
                name: singleVendorDoc.name,
                phone: singleVendorDoc.phone,
                company: singleVendorDoc.company,
                gstin: singleVendorDoc.gstin,
            }
            : {
                _id: 'all',
                name: 'All Vendors Combined (Master Payable Ledger)',
            },
        openingBalance,
        openingDebit,
        openingCredit,
        totalDebit: periodDebit,
        totalCredit: periodCredit,
        allTimeTotalDebit: allTimeDebit,
        allTimeTotalCredit: allTimeCredit,
        closingBalance: openingBalance + periodDebit - periodCredit,
        allTimeClosingBalance: allTimeDebit - allTimeCredit,
        totalPurchases: stockPurchases.length,
        totalPayables: generalPayables.length,
        totalPayments: vendorPayments.length,
        entries: displayEntries,
    };
};
exports.buildPayableLedger = buildPayableLedger;
/**
 * Full live Accounts Payable Summary across StockPurchases, VendorPayables, and Advance VendorPayments.
 */
const getAccountingSummaryData = async (params) => {
    const { accountId, allowedAccounts, startDate, endDate } = params;
    await (0, exports.ensureLegacyPaymentsConsolidated)();
    const accFilter = (0, exports.buildAccountFilter)(accountId, allowedAccounts);
    const spDateFilter = {};
    const vpDateFilter = {};
    const vPayDateFilter = {};
    if (startDate || endDate) {
        spDateFilter.purchaseDate = {};
        vpDateFilter.payableDate = {};
        vPayDateFilter.paymentDate = {};
        if (startDate) {
            spDateFilter.purchaseDate.$gte = new Date(startDate);
            vpDateFilter.payableDate.$gte = new Date(startDate);
            vPayDateFilter.paymentDate.$gte = new Date(startDate);
        }
        if (endDate) {
            const end = new Date(endDate + 'T23:59:59.999Z');
            spDateFilter.purchaseDate.$lte = end;
            vpDateFilter.payableDate.$lte = end;
            vPayDateFilter.paymentDate.$lte = end;
        }
    }
    const [purchases, payables, payments, allVendors] = await Promise.all([
        StockPurchase_1.StockPurchase.find({ isDeleted: false, ...accFilter, ...spDateFilter }).populate('vendor', 'name phone').lean(),
        VendorPayable_1.VendorPayable.find({ isDeleted: false, ...accFilter, ...vpDateFilter }).populate('vendor', 'name phone').lean(),
        VendorPayment_1.VendorPayment.find({ isDeleted: false, ...accFilter, ...vPayDateFilter }).populate('vendor', 'name phone').lean(),
        Vendor_1.Vendor.find({ isActive: true }).select('name phone company').lean(),
    ]);
    let totalPurchased = 0;
    let totalOtherPayables = 0;
    let totalPaidOnBills = 0;
    let totalAdvanceCredit = 0;
    let totalDueOnBills = 0;
    let paidCount = 0;
    let partialCount = 0;
    let unpaidCount = 0;
    const vendorMap = new Map();
    const ensureVendor = (vId, vName, vPhone) => {
        let existing = vendorMap.get(vId);
        if (!existing) {
            existing = {
                vendorId: vId,
                vendorName: vName,
                vendorPhone: vPhone || '',
                totalPurchased: 0,
                totalOtherPayables: 0,
                totalDebit: 0,
                totalPaid: 0,
                totalAdvance: 0,
                totalDue: 0,
                netBalance: 0,
                invoiceCount: 0,
                payableCount: 0,
                unpaidCount: 0,
                paymentsCount: 0,
            };
            vendorMap.set(vId, existing);
        }
        return existing;
    };
    for (const p of purchases) {
        const pTotal = p.totalAmount || 0;
        const pPaid = p.paidAmount ?? (p.paymentStatus === 'paid' ? pTotal : 0);
        const pDue = p.dueAmount ?? Math.max(0, pTotal - pPaid);
        totalPurchased += pTotal;
        totalPaidOnBills += pPaid;
        totalDueOnBills += pDue;
        if (p.paymentStatus === 'paid')
            paidCount++;
        else if (p.paymentStatus === 'partial')
            partialCount++;
        else
            unpaidCount++;
        const vObj = p.vendor && typeof p.vendor === 'object' ? p.vendor : null;
        const vendorId = vObj?._id ? vObj._id.toString() : p.vendor ? p.vendor.toString() : 'unknown';
        const vendorName = vObj?.name || 'Unknown Vendor';
        const entry = ensureVendor(vendorId, vendorName, vObj?.phone);
        entry.totalPurchased += pTotal;
        entry.totalDebit += pTotal;
        entry.totalPaid += pPaid;
        entry.totalDue += pDue;
        entry.invoiceCount += 1;
        if (p.paymentStatus !== 'paid')
            entry.unpaidCount += 1;
    }
    for (const vp of payables) {
        const pTotal = vp.totalAmount || 0;
        const pPaid = vp.paidAmount ?? (vp.paymentStatus === 'paid' ? pTotal : 0);
        const pDue = vp.dueAmount ?? Math.max(0, pTotal - pPaid);
        totalOtherPayables += pTotal;
        totalPaidOnBills += pPaid;
        totalDueOnBills += pDue;
        if (vp.paymentStatus === 'paid')
            paidCount++;
        else if (vp.paymentStatus === 'partial')
            partialCount++;
        else
            unpaidCount++;
        const vObj = vp.vendor && typeof vp.vendor === 'object' ? vp.vendor : null;
        const vendorId = vObj?._id ? vObj._id.toString() : vp.vendor ? vp.vendor.toString() : 'unknown';
        const vendorName = vObj?.name || 'Unknown Vendor';
        const entry = ensureVendor(vendorId, vendorName, vObj?.phone);
        entry.totalOtherPayables += pTotal;
        entry.totalDebit += pTotal;
        entry.totalPaid += pPaid;
        entry.totalDue += pDue;
        entry.payableCount += 1;
        if (vp.paymentStatus !== 'paid')
            entry.unpaidCount += 1;
    }
    for (const vpay of payments) {
        const adv = vpay.unallocatedAmount || 0;
        totalAdvanceCredit += adv;
        const vObj = vpay.vendor && typeof vpay.vendor === 'object' ? vpay.vendor : null;
        const vendorId = vObj?._id ? vObj._id.toString() : vpay.vendor ? vpay.vendor.toString() : 'unknown';
        const vendorName = vObj?.name || 'Unknown Vendor';
        const entry = ensureVendor(vendorId, vendorName, vObj?.phone);
        entry.totalAdvance += adv;
        entry.totalPaid += adv;
        entry.paymentsCount += 1;
    }
    // Ensure even active vendors with no transactions are searchable/known
    for (const v of allVendors) {
        const idStr = v._id.toString();
        if (!vendorMap.has(idStr)) {
            // Only add to vendorMap if we want active list; better keep vendorMap for active ledger vendors or calculate netBalance
        }
        else {
            const existing = vendorMap.get(idStr);
            if (!existing.vendorName || existing.vendorName === 'Unknown Vendor')
                existing.vendorName = v.name;
            if (!existing.vendorPhone && v.phone)
                existing.vendorPhone = v.phone;
        }
    }
    for (const v of vendorMap.values()) {
        v.netBalance = v.totalDue - v.totalAdvance;
        v.totalDue = Math.max(0, v.totalDue - v.totalAdvance);
    }
    const totalPaid = totalPaidOnBills + totalAdvanceCredit;
    const totalInvoiced = totalPurchased + totalOtherPayables;
    const totalDue = Math.max(0, totalDueOnBills - totalAdvanceCredit);
    const vendors = Array.from(vendorMap.values()).sort((a, b) => b.totalDue - a.totalDue);
    return {
        totalPurchased,
        totalOtherPayables,
        totalInvoiced,
        totalPaid,
        totalAdvanceCredit,
        totalDue,
        totalPurchases: purchases.length,
        totalPayablesCount: payables.length,
        totalPaymentsCount: payments.length,
        paidCount,
        partialCount,
        unpaidCount,
        vendors,
    };
};
exports.getAccountingSummaryData = getAccountingSummaryData;
//# sourceMappingURL=payableLedger.service.js.map
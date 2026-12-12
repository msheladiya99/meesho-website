import mongoose from 'mongoose';
import { PaymentMode } from '../models/StockPurchase';
import { IVendorPayment } from '../models/VendorPayment';
export declare const buildAccountFilter: (accountId?: string, allowedAccounts?: string[]) => Record<string, unknown>;
export declare const generateVendorPaymentNumber: (paymentDate?: Date | string) => string;
/**
 * Strip legacy auto-generated "(Part of ₹X vendor payment)" suffix so notes read cleanly.
 */
export declare const stripLegacyPartNote: (rawNote?: string) => {
    cleanNote: string;
    partTotalPaise: number;
};
/**
 * One-time / idempotent consolidation of historical per-bill split payment slices
 * (created before VendorPayment batches existed) into unified VendorPayment records.
 */
export declare const consolidateLegacyVendorPayments: () => Promise<number>;
export declare const ensureLegacyPaymentsConsolidated: () => Promise<void>;
/**
 * Create a single consolidated Partner Expense record when a partner pays a vendor bill or lump-sum out-of-pocket.
 */
export declare const createPartnerExpenseForVendorPayment: (params: {
    businessAccount: mongoose.Types.ObjectId;
    paidByPartnerId: string;
    amount: number;
    paymentDate: Date;
    description: string;
    vendorName: string;
    paymentMode?: PaymentMode;
    notes?: string;
    createdBy?: mongoose.Types.ObjectId;
}) => Promise<mongoose.Types.ObjectId | undefined>;
/**
 * Record a unified Vendor Payment (single invoice, lump-sum FIFO across bills, specific bills, or on-account advance).
 */
export declare const recordUnifiedVendorPayment: (params: {
    businessAccount?: string;
    allowedAccounts?: string[];
    vendorId: string;
    amount: number;
    paymentDate?: Date | string;
    paymentMode?: PaymentMode;
    paidBy?: 'business' | 'partner';
    paidByPartner?: string;
    referenceNumber?: string;
    notes?: string;
    allocationMode?: 'fifo' | 'specific' | 'advance';
    selectedBills?: Array<{
        targetType: 'StockPurchase' | 'VendorPayable';
        targetId: string;
        amount?: number;
    }>;
    allowAdvance?: boolean;
    userId?: string;
}) => Promise<{
    vendorPayment: (mongoose.Document<unknown, {}, IVendorPayment, {}, mongoose.DefaultSchemaOptions> & IVendorPayment & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    } & {
        id: string;
    }) | null;
    totalPaid: number;
    allocatedAmount: number;
    unallocatedAmount: number;
    allocatedInvoicesCount: number;
    remainingVendorDue: number;
}>;
/**
 * Delete / reverse a unified VendorPayment and restore all linked bill due balances.
 */
export declare const deleteUnifiedVendorPayment: (paymentId: string, allowedAccounts?: string[], isAdmin?: boolean, userId?: string) => Promise<mongoose.Document<unknown, {}, IVendorPayment, {}, mongoose.DefaultSchemaOptions> & IVendorPayment & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
} & {
    id: string;
}>;
export interface UnifiedPaymentListItem {
    _id: string;
    paymentNumber?: string;
    source: 'vendor_payment' | 'legacy_bill_payment' | 'direct_bill_paid';
    canDelete: boolean;
    paymentDate: string;
    amount: number;
    allocatedAmount: number;
    unallocatedAmount: number;
    vendor: {
        _id: string;
        name: string;
        phone?: string;
        company?: string;
    } | null;
    businessAccount?: {
        _id: string;
        name: string;
        gstin?: string;
    } | null;
    paidBy: 'business' | 'partner';
    paidByPartner?: {
        _id: string;
        name: string;
    } | null;
    paymentMode: string;
    referenceNumber?: string;
    notes?: string;
    allocations: Array<{
        targetType: 'StockPurchase' | 'VendorPayable';
        targetId: string;
        invoiceNumber?: string;
        amount: number;
    }>;
    purchaseId?: string;
    embeddedPaymentId?: string;
}
/**
 * List ALL Vendor Payments made by Date (merges first-class VendorPayment + legacy embedded bill payments).
 */
export declare const listUnifiedVendorPayments: (params: {
    accountId?: string;
    allowedAccounts?: string[];
    vendorId?: string;
    startDate?: string;
    endDate?: string;
    paidBy?: string;
    paymentMode?: string;
    search?: string;
    page?: number;
    limit?: number;
}) => Promise<{
    payments: UnifiedPaymentListItem[];
    pagination: {
        page: number;
        limit: number;
        total: number;
        pages: number;
    };
    summary: {
        totalPaidAmount: number;
        businessPaidAmount: number;
        partnerPaidAmount: number;
        paymentCount: number;
    };
}>;
export interface PayableLedgerEntryDTO {
    id: string;
    date: string;
    type: 'debit' | 'credit';
    entryType: 'purchase' | 'payable' | 'payment';
    vendorId?: string;
    vendorName?: string;
    invoiceNumber?: string;
    paymentNumber?: string;
    category?: string;
    description: string;
    debit: number;
    credit: number;
    runningBalance: number;
    paidBy?: 'business' | 'partner';
    paymentMode?: string;
    paidByPartner?: any;
    referenceNumber?: string;
    notes?: string;
    purchaseId?: string;
    payableId?: string;
    vendorPaymentId?: string;
    paymentId?: string;
    allocations?: Array<{
        targetType: string;
        targetId: string;
        invoiceNumber?: string;
        amount: number;
    }>;
    unallocatedAmount?: number;
}
/**
 * Build unified chronological Accounts Payable Ledger (Khaata) for EITHER a single vendor OR ALL vendors combined.
 */
export declare const buildPayableLedger: (params: {
    accountId?: string;
    allowedAccounts?: string[];
    vendorId?: string;
    entryType?: string;
    startDate?: string;
    endDate?: string;
    search?: string;
}) => Promise<{
    vendor: {
        _id: any;
        name: any;
        phone: any;
        company: any;
        gstin: any;
    } | {
        phone?: undefined;
        company?: undefined;
        gstin?: undefined;
        _id: string;
        name: string;
    };
    openingBalance: number;
    openingDebit: number;
    openingCredit: number;
    totalDebit: number;
    totalCredit: number;
    allTimeTotalDebit: number;
    allTimeTotalCredit: number;
    closingBalance: number;
    allTimeClosingBalance: number;
    totalPurchases: number;
    totalPayables: number;
    totalPayments: number;
    entries: PayableLedgerEntryDTO[];
}>;
/**
 * Full live Accounts Payable Summary across StockPurchases, VendorPayables, and Advance VendorPayments.
 */
export declare const getAccountingSummaryData: (params: {
    accountId?: string;
    allowedAccounts?: string[];
    startDate?: string;
    endDate?: string;
}) => Promise<{
    totalPurchased: number;
    totalOtherPayables: number;
    totalInvoiced: number;
    totalPaid: number;
    totalAdvanceCredit: number;
    totalDue: number;
    totalPurchases: number;
    totalPayablesCount: number;
    totalPaymentsCount: number;
    paidCount: number;
    partialCount: number;
    unpaidCount: number;
    vendors: {
        vendorId: string;
        vendorName: string;
        vendorPhone?: string;
        totalPurchased: number;
        totalOtherPayables: number;
        totalDebit: number;
        totalPaid: number;
        totalAdvance: number;
        totalDue: number;
        netBalance: number;
        invoiceCount: number;
        payableCount: number;
        unpaidCount: number;
        paymentsCount: number;
    }[];
}>;
//# sourceMappingURL=payableLedger.service.d.ts.map
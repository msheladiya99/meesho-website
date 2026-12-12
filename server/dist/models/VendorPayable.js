"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.VendorPayable = void 0;
const mongoose_1 = __importStar(require("mongoose"));
const vendorPayablePaymentSchema = new mongoose_1.Schema({
    paymentBatchId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'VendorPayment', index: true },
    amount: { type: Number, required: true, min: 1 },
    paymentDate: { type: Date, default: Date.now },
    paidBy: { type: String, enum: ['business', 'partner'], default: 'business' },
    paymentMode: {
        type: String,
        enum: ['upi', 'bank_transfer', 'cash', 'cheque', 'partner_out_of_pocket', 'other'],
        default: 'upi',
    },
    paidByPartner: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Partner' },
    referenceNumber: { type: String, trim: true },
    notes: { type: String, trim: true },
    linkedExpenseId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Expense' },
    recordedBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
    createdAt: { type: Date, default: Date.now },
}, { _id: true });
const vendorPayableSchema = new mongoose_1.Schema({
    businessAccount: { type: mongoose_1.Schema.Types.ObjectId, ref: 'BusinessAccount', required: true },
    vendor: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Vendor', required: true },
    payableDate: { type: Date, required: true },
    dueDate: { type: Date },
    billNumber: { type: String, trim: true },
    category: { type: String, required: true, trim: true, default: 'Other Payable' },
    description: { type: String, required: true, trim: true },
    totalAmount: { type: Number, required: true, min: 1 }, // paise
    paidAmount: { type: Number, default: 0, min: 0 }, // paise
    dueAmount: { type: Number, default: 0, min: 0 }, // paise
    paymentStatus: { type: String, enum: ['paid', 'partial', 'unpaid'], default: 'unpaid' },
    payments: { type: [vendorPayablePaymentSchema], default: [] },
    notes: { type: String, trim: true },
    isDeleted: { type: Boolean, default: false },
    createdBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
vendorPayableSchema.pre('save', function () {
    if (Array.isArray(this.payments) && this.payments.length > 0) {
        this.paidAmount = this.payments.reduce((sum, p) => sum + (p.amount || 0), 0);
    }
    else if (this.isModified('payments') && this.payments.length === 0 && !this.isNew) {
        // Only zero out if payments were explicitly cleared after creation and not manually marked paid
        if (this.paymentStatus !== 'paid') {
            this.paidAmount = 0;
        }
    }
    this.dueAmount = Math.max(0, (this.totalAmount || 0) - (this.paidAmount || 0));
    if ((this.paidAmount || 0) <= 0) {
        this.paymentStatus = 'unpaid';
    }
    else if ((this.paidAmount || 0) >= (this.totalAmount || 0)) {
        this.paymentStatus = 'paid';
        this.dueAmount = 0;
    }
    else {
        this.paymentStatus = 'partial';
    }
});
vendorPayableSchema.index({ businessAccount: 1, payableDate: -1 });
vendorPayableSchema.index({ vendor: 1, isDeleted: 1 });
exports.VendorPayable = mongoose_1.default.model('VendorPayable', vendorPayableSchema);
//# sourceMappingURL=VendorPayable.js.map
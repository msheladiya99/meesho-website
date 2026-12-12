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
exports.StockPurchase = void 0;
const mongoose_1 = __importStar(require("mongoose"));
const stockPurchasePaymentSchema = new mongoose_1.Schema({
    paymentBatchId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'VendorPayment', index: true },
    amount: { type: Number, required: true, min: 1 },
    paymentDate: { type: Date, default: Date.now },
    paidBy: { type: String, enum: ['business', 'partner'], default: 'business' },
    paymentMode: {
        type: String,
        enum: ['upi', 'bank_transfer', 'cash', 'cheque', 'partner_out_of_pocket', 'other'],
        default: 'upi'
    },
    paidByPartner: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Partner' },
    referenceNumber: { type: String, trim: true },
    notes: { type: String, trim: true },
    recordedBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
    linkedExpenseId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Expense' },
    createdAt: { type: Date, default: Date.now },
}, { _id: true });
const stockPurchaseItemSchema = new mongoose_1.Schema({
    product: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Product', required: false },
    quantityPurchased: { type: Number, required: true, min: 1 },
    purchasePricePerUnit: { type: Number, required: true }, // paise
    totalAmount: { type: Number, required: true }, // paise
}, { _id: false });
const stockPurchaseSchema = new mongoose_1.Schema({
    businessAccount: { type: mongoose_1.Schema.Types.ObjectId, ref: 'BusinessAccount', required: true },
    purchaseDate: { type: Date, required: true },
    vendor: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Vendor', required: true },
    vendorInvoiceNumber: { type: String, trim: true },
    totalQuantity: { type: Number, default: 0, min: 0 },
    purchasePricePerUnit: { type: Number, default: 0 }, // paise
    items: { type: [stockPurchaseItemSchema], default: [] },
    discount: { type: Number, default: 0 },
    additionalCosts: { type: Number, default: 0 },
    taxAmount: { type: Number, default: 0 },
    totalAmount: { type: Number, required: true }, // paise
    paidAmount: { type: Number, default: 0, min: 0 }, // paise
    dueAmount: { type: Number, default: 0, min: 0 }, // paise
    paymentStatus: { type: String, enum: ['paid', 'partial', 'unpaid'], default: 'unpaid' },
    payments: { type: [stockPurchasePaymentSchema], default: [] },
    notes: { type: String },
    isDeleted: { type: Boolean, default: false },
    createdBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
stockPurchaseSchema.pre('save', function () {
    if (Array.isArray(this.payments) && this.payments.length > 0) {
        this.paidAmount = this.payments.reduce((sum, p) => sum + (p.amount || 0), 0);
    }
    else if (this.isModified('payments') && (!this.payments || this.payments.length === 0) && !this.isNew) {
        this.paidAmount = 0;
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
stockPurchaseSchema.index({ businessAccount: 1, purchaseDate: -1 });
stockPurchaseSchema.index({ vendor: 1 });
stockPurchaseSchema.index({ 'items.product': 1 });
// No pre-save hooks - stock movements are recorded explicitly in the route
exports.StockPurchase = mongoose_1.default.model('StockPurchase', stockPurchaseSchema);
//# sourceMappingURL=StockPurchase.js.map
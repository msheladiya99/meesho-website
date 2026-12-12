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
exports.VendorPayment = void 0;
const mongoose_1 = __importStar(require("mongoose"));
const allocationSchema = new mongoose_1.Schema({
    targetType: { type: String, enum: ['StockPurchase', 'VendorPayable'], required: true },
    targetId: { type: mongoose_1.Schema.Types.ObjectId, required: true },
    invoiceNumber: { type: String, trim: true },
    amount: { type: Number, required: true, min: 1 },
}, { _id: false });
const vendorPaymentSchema = new mongoose_1.Schema({
    paymentNumber: { type: String, required: true, trim: true },
    businessAccount: { type: mongoose_1.Schema.Types.ObjectId, ref: 'BusinessAccount', required: true },
    vendor: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Vendor', required: true },
    paymentDate: { type: Date, required: true, index: true },
    amount: { type: Number, required: true, min: 1 }, // paise
    allocatedAmount: { type: Number, default: 0, min: 0 },
    unallocatedAmount: { type: Number, default: 0, min: 0 },
    paidBy: { type: String, enum: ['business', 'partner'], default: 'business' },
    paidByPartner: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Partner' },
    paymentMode: {
        type: String,
        enum: ['upi', 'bank_transfer', 'cash', 'cheque', 'partner_out_of_pocket', 'other'],
        default: 'upi',
    },
    referenceNumber: { type: String, trim: true },
    notes: { type: String, trim: true },
    allocations: { type: [allocationSchema], default: [] },
    linkedExpenseId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Expense' },
    recordedBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
    isDeleted: { type: Boolean, default: false, index: true },
}, { timestamps: true });
vendorPaymentSchema.index({ businessAccount: 1, paymentDate: -1 });
vendorPaymentSchema.index({ vendor: 1, paymentDate: -1 });
exports.VendorPayment = mongoose_1.default.model('VendorPayment', vendorPaymentSchema);
//# sourceMappingURL=VendorPayment.js.map
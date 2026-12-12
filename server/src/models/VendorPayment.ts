import mongoose, { Schema, Document } from 'mongoose';
import { PaymentMode } from './StockPurchase';

export interface IVendorPaymentAllocation {
  targetType: 'StockPurchase' | 'VendorPayable';
  targetId: mongoose.Types.ObjectId;
  invoiceNumber?: string;
  amount: number; // paise
}

export interface IVendorPayment extends Document {
  paymentNumber: string;
  businessAccount: mongoose.Types.ObjectId;
  vendor: mongoose.Types.ObjectId;
  paymentDate: Date;
  amount: number;             // total cash paid in paise (e.g., 1000000 for ₹10,000)
  allocatedAmount: number;    // paise applied to bills
  unallocatedAmount: number;  // advance / on-account credit in paise
  paidBy: 'business' | 'partner';
  paidByPartner?: mongoose.Types.ObjectId;
  paymentMode: PaymentMode;
  referenceNumber?: string;
  notes?: string;
  allocations: IVendorPaymentAllocation[];
  linkedExpenseId?: mongoose.Types.ObjectId;
  recordedBy?: mongoose.Types.ObjectId;
  isDeleted: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const allocationSchema = new Schema<IVendorPaymentAllocation>(
  {
    targetType: { type: String, enum: ['StockPurchase', 'VendorPayable'], required: true },
    targetId: { type: Schema.Types.ObjectId, required: true },
    invoiceNumber: { type: String, trim: true },
    amount: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

const vendorPaymentSchema = new Schema<IVendorPayment>(
  {
    paymentNumber: { type: String, required: true, trim: true },
    businessAccount: { type: Schema.Types.ObjectId, ref: 'BusinessAccount', required: true },
    vendor: { type: Schema.Types.ObjectId, ref: 'Vendor', required: true },
    paymentDate: { type: Date, required: true, index: true },
    amount: { type: Number, required: true, min: 1 }, // paise
    allocatedAmount: { type: Number, default: 0, min: 0 },
    unallocatedAmount: { type: Number, default: 0, min: 0 },
    paidBy: { type: String, enum: ['business', 'partner'], default: 'business' },
    paidByPartner: { type: Schema.Types.ObjectId, ref: 'Partner' },
    paymentMode: {
      type: String,
      enum: ['upi', 'bank_transfer', 'cash', 'cheque', 'partner_out_of_pocket', 'other'],
      default: 'upi',
    },
    referenceNumber: { type: String, trim: true },
    notes: { type: String, trim: true },
    allocations: { type: [allocationSchema], default: [] },
    linkedExpenseId: { type: Schema.Types.ObjectId, ref: 'Expense' },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    isDeleted: { type: Boolean, default: false, index: true },
  },
  { timestamps: true }
);

vendorPaymentSchema.index({ businessAccount: 1, paymentDate: -1 });
vendorPaymentSchema.index({ vendor: 1, paymentDate: -1 });

export const VendorPayment = mongoose.model<IVendorPayment>('VendorPayment', vendorPaymentSchema);

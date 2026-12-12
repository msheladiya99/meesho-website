import mongoose, { Schema, Document } from 'mongoose';
import { PaymentMode } from './StockPurchase';

export interface IVendorPayablePayment {
  _id?: mongoose.Types.ObjectId;
  paymentBatchId?: mongoose.Types.ObjectId;
  amount: number; // paise
  paymentDate: Date;
  paidBy: 'business' | 'partner';
  paymentMode: PaymentMode;
  paidByPartner?: mongoose.Types.ObjectId;
  referenceNumber?: string;
  notes?: string;
  linkedExpenseId?: mongoose.Types.ObjectId;
  recordedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
}

export interface IVendorPayable extends Document {
  businessAccount: mongoose.Types.ObjectId;
  vendor: mongoose.Types.ObjectId;
  payableDate: Date;
  dueDate?: Date;
  billNumber?: string;
  category: string;
  description: string;
  totalAmount: number; // paise
  paidAmount: number;  // paise
  dueAmount: number;   // paise
  paymentStatus: 'paid' | 'partial' | 'unpaid';
  payments: IVendorPayablePayment[];
  notes?: string;
  isDeleted: boolean;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const vendorPayablePaymentSchema = new Schema<IVendorPayablePayment>(
  {
    paymentBatchId: { type: Schema.Types.ObjectId, ref: 'VendorPayment', index: true },
    amount: { type: Number, required: true, min: 1 },
    paymentDate: { type: Date, default: Date.now },
    paidBy: { type: String, enum: ['business', 'partner'], default: 'business' },
    paymentMode: {
      type: String,
      enum: ['upi', 'bank_transfer', 'cash', 'cheque', 'partner_out_of_pocket', 'other'],
      default: 'upi',
    },
    paidByPartner: { type: Schema.Types.ObjectId, ref: 'Partner' },
    referenceNumber: { type: String, trim: true },
    notes: { type: String, trim: true },
    linkedExpenseId: { type: Schema.Types.ObjectId, ref: 'Expense' },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const vendorPayableSchema = new Schema<IVendorPayable>(
  {
    businessAccount: { type: Schema.Types.ObjectId, ref: 'BusinessAccount', required: true },
    vendor: { type: Schema.Types.ObjectId, ref: 'Vendor', required: true },
    payableDate: { type: Date, required: true },
    dueDate: { type: Date },
    billNumber: { type: String, trim: true },
    category: { type: String, required: true, trim: true, default: 'Other Payable' },
    description: { type: String, required: true, trim: true },
    totalAmount: { type: Number, required: true, min: 1 }, // paise
    paidAmount: { type: Number, default: 0, min: 0 },      // paise
    dueAmount: { type: Number, default: 0, min: 0 },       // paise
    paymentStatus: { type: String, enum: ['paid', 'partial', 'unpaid'], default: 'unpaid' },
    payments: { type: [vendorPayablePaymentSchema], default: [] },
    notes: { type: String, trim: true },
    isDeleted: { type: Boolean, default: false },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

vendorPayableSchema.pre('save', function () {
  if (Array.isArray(this.payments) && this.payments.length > 0) {
    this.paidAmount = this.payments.reduce((sum, p) => sum + (p.amount || 0), 0);
  } else if (this.isModified('payments') && this.payments.length === 0 && !this.isNew) {
    // Only zero out if payments were explicitly cleared after creation and not manually marked paid
    if (this.paymentStatus !== 'paid') {
      this.paidAmount = 0;
    }
  }

  this.dueAmount = Math.max(0, (this.totalAmount || 0) - (this.paidAmount || 0));
  if ((this.paidAmount || 0) <= 0) {
    this.paymentStatus = 'unpaid';
  } else if ((this.paidAmount || 0) >= (this.totalAmount || 0)) {
    this.paymentStatus = 'paid';
    this.dueAmount = 0;
  } else {
    this.paymentStatus = 'partial';
  }
});

vendorPayableSchema.index({ businessAccount: 1, payableDate: -1 });
vendorPayableSchema.index({ vendor: 1, isDeleted: 1 });

export const VendorPayable = mongoose.model<IVendorPayable>('VendorPayable', vendorPayableSchema);

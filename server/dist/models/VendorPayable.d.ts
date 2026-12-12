import mongoose, { Document } from 'mongoose';
import { PaymentMode } from './StockPurchase';
export interface IVendorPayablePayment {
    _id?: mongoose.Types.ObjectId;
    paymentBatchId?: mongoose.Types.ObjectId;
    amount: number;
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
    totalAmount: number;
    paidAmount: number;
    dueAmount: number;
    paymentStatus: 'paid' | 'partial' | 'unpaid';
    payments: IVendorPayablePayment[];
    notes?: string;
    isDeleted: boolean;
    createdBy?: mongoose.Types.ObjectId;
    createdAt: Date;
    updatedAt: Date;
}
export declare const VendorPayable: mongoose.Model<IVendorPayable, {}, {}, {}, Document<unknown, {}, IVendorPayable, {}, mongoose.DefaultSchemaOptions> & IVendorPayable & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
} & {
    id: string;
}, any, IVendorPayable & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}>;
//# sourceMappingURL=VendorPayable.d.ts.map
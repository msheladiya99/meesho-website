import mongoose, { Document } from 'mongoose';
import { PaymentMode } from './StockPurchase';
export interface IVendorPaymentAllocation {
    targetType: 'StockPurchase' | 'VendorPayable';
    targetId: mongoose.Types.ObjectId;
    invoiceNumber?: string;
    amount: number;
}
export interface IVendorPayment extends Document {
    paymentNumber: string;
    businessAccount: mongoose.Types.ObjectId;
    vendor: mongoose.Types.ObjectId;
    paymentDate: Date;
    amount: number;
    allocatedAmount: number;
    unallocatedAmount: number;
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
export declare const VendorPayment: mongoose.Model<IVendorPayment, {}, {}, {}, Document<unknown, {}, IVendorPayment, {}, mongoose.DefaultSchemaOptions> & IVendorPayment & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
} & {
    id: string;
}, any, IVendorPayment & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}>;
//# sourceMappingURL=VendorPayment.d.ts.map
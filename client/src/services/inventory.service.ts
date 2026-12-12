import api from '../lib/axios';
import type {
  ApiResponse,
  Product,
  Category,
  StockPurchase,
  StockMovement,
  Vendor,
  PaginationParams,
  StockAccountingSummary,
  VendorLedgerResponse,
  VendorPayable,
  VendorPaymentRecord,
} from '../types';

export const productsApi = {
  list: (params?: PaginationParams) =>
    api.get<ApiResponse<Product[]>>('/products', { params }),
  get: (id: string) => api.get<ApiResponse<Product>>(`/products/${id}`),
  create: (data: Partial<Product>) => api.post<ApiResponse<Product>>('/products', data),
  update: (id: string, data: Partial<Product>) => api.put<ApiResponse<Product>>(`/products/${id}`, data),
  delete: (id: string) => api.delete(`/products/${id}`),
  bulkUpdatePacking: (data: {
    productIds: string[] | 'all';
    boxCost: number;
    stickerCost: number;
    bagCardCost: number;
    printLabelCost: number;
    packingPreset?: string;
  }) => api.post<ApiResponse<{ modifiedCount: number }>>('/products/bulk-update-packing', data),
  syncStockCost: (data?: { unitCost?: number }) =>
    api.post<ApiResponse<{ modifiedCount: number; targetPrice: number }>>('/products/sync-stock-cost', data || {}),
  bulkUpdateCost: (data: { productIds: string[] | 'all'; purchaseCost: number }) =>
    api.post<ApiResponse<{ modifiedCount: number }>>('/products/bulk-update-cost', data),
};

export const categoriesApi = {
  list: () => api.get<ApiResponse<Category[]>>('/categories'),
  create: (data: Partial<Category>) => api.post('/categories', data),
  update: (id: string, data: Partial<Category>) => api.put(`/categories/${id}`, data),
  delete: (id: string) => api.delete(`/categories/${id}`),
};

export const vendorsApi = {
  list: () => api.get<ApiResponse<Vendor[]>>('/vendors'),
  create: (data: Partial<Vendor>) => api.post('/vendors', data),
  update: (id: string, data: Partial<Vendor>) => api.put(`/vendors/${id}`, data),
  delete: (id: string) => api.delete(`/vendors/${id}`),
};

export const stockPurchasesApi = {
  list: (params?: PaginationParams & { startDate?: string; endDate?: string }) =>
    api.get<ApiResponse<StockPurchase[]>>('/stock-purchases', { params }),
  getAccountingSummary: (params?: { accountId?: string; startDate?: string; endDate?: string }) =>
    api.get<ApiResponse<StockAccountingSummary>>('/stock-purchases/accounting-summary', { params }),
  getNextInvoiceNumber: (params?: { accountId?: string }) =>
    api.get<ApiResponse<{ nextInvoiceNumber: string; totalPurchases: number }>>('/stock-purchases/next-invoice-number', { params }),
  get: (id: string) => api.get<ApiResponse<StockPurchase>>(`/stock-purchases/${id}`),
  create: (data: Partial<StockPurchase>) => api.post<ApiResponse<StockPurchase>>('/stock-purchases', data),
  update: (id: string, data: Partial<StockPurchase>) => api.put<ApiResponse<StockPurchase>>(`/stock-purchases/${id}`, data),
  delete: (id: string) => api.delete(`/stock-purchases/${id}`),
  recordPayment: (id: string, data: {
    amount: number;
    paymentDate?: string;
    paidBy?: 'business' | 'partner';
    paymentMode?: string;
    paidByPartner?: string;
    referenceNumber?: string;
    notes?: string;
  }) => api.post<ApiResponse<StockPurchase>>(`/stock-purchases/${id}/payments`, data),
  deletePayment: (id: string, paymentId: string) =>
    api.delete<ApiResponse<StockPurchase>>(`/stock-purchases/${id}/payments/${paymentId}`),
  getVendorLedger: (vendorId: string, params?: { accountId?: string; startDate?: string; endDate?: string; entryType?: string; search?: string }) =>
    api.get<ApiResponse<VendorLedgerResponse>>(`/stock-purchases/vendor/${vendorId}/ledger`, { params }),
  getPayableLedger: (params?: { accountId?: string; vendorId?: string; entryType?: string; startDate?: string; endDate?: string; search?: string }) =>
    api.get<ApiResponse<VendorLedgerResponse>>('/stock-purchases/payable-ledger', { params }),
  payVendorDue: (vendorId: string, data: {
    amount: number;
    paymentDate?: string;
    paidBy?: 'business' | 'partner';
    paymentMode?: string;
    paidByPartner?: string;
    referenceNumber?: string;
    notes?: string;
    businessAccount?: string;
    allowAdvance?: boolean;
  }) => api.post<ApiResponse<{ totalPaid: number; allocatedInvoicesCount: number; remainingVendorDue: number; vendorPayment?: VendorPaymentRecord }>>(`/stock-purchases/vendor/${vendorId}/pay-due`, data),
  listVendorPayments: (params?: {
    accountId?: string;
    vendorId?: string;
    startDate?: string;
    endDate?: string;
    paidBy?: string;
    paymentMode?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) =>
    api.get<{
      success: boolean;
      payments: VendorPaymentRecord[];
      pagination: { page: number; limit: number; total: number; pages: number };
      summary: { totalPaidAmount: number; businessPaidAmount: number; partnerPaidAmount: number; paymentCount: number };
    }>('/stock-purchases/vendor-payments', { params }),
  recordVendorPayment: (data: {
    businessAccount?: string;
    vendorId: string;
    amount: number;
    paymentDate?: string;
    paidBy?: 'business' | 'partner';
    paymentMode?: string;
    paidByPartner?: string;
    referenceNumber?: string;
    notes?: string;
    allocationMode?: 'fifo' | 'specific' | 'advance';
    selectedBills?: Array<{ targetType: 'StockPurchase' | 'VendorPayable'; targetId: string; amount?: number }>;
    allowAdvance?: boolean;
  }) =>
    api.post<
      ApiResponse<{
        vendorPayment: VendorPaymentRecord;
        totalPaid: number;
        allocatedAmount: number;
        unallocatedAmount: number;
        allocatedInvoicesCount: number;
        remainingVendorDue: number;
      }>
    >('/stock-purchases/vendor-payments', data),
  deleteVendorPayment: (paymentId: string) =>
    api.delete<ApiResponse<void>>(`/stock-purchases/vendor-payments/${paymentId}`),
  listPayables: (params?: { accountId?: string; vendorId?: string; startDate?: string; endDate?: string; status?: string }) =>
    api.get<ApiResponse<VendorPayable[]>>('/stock-purchases/payables', { params }),
  createPayable: (data: {
    businessAccount?: string;
    vendor: string;
    payableDate: string;
    dueDate?: string;
    billNumber?: string;
    category: string;
    description: string;
    totalAmount: number;
    paymentStatus?: 'paid' | 'unpaid';
    notes?: string;
  }) => api.post<ApiResponse<VendorPayable>>('/stock-purchases/payables', data),
  updatePayable: (id: string, data: Partial<VendorPayable>) =>
    api.put<ApiResponse<VendorPayable>>(`/stock-purchases/payables/${id}`, data),
  recordPayablePayment: (id: string, data: {
    amount: number;
    paymentDate?: string;
    paidBy?: 'business' | 'partner';
    paymentMode?: string;
    paidByPartner?: string;
    referenceNumber?: string;
    notes?: string;
  }) => api.post<ApiResponse<VendorPayable>>(`/stock-purchases/payables/${id}/payments`, data),
  deletePayable: (id: string) => api.delete(`/stock-purchases/payables/${id}`),
};

export const inventoryApi = {
  list: (params?: { accountId?: string; search?: string; categoryId?: string }) =>
    api.get<ApiResponse<Product[]>>('/inventory', { params }),
  movements: (productId: string, params?: PaginationParams) =>
    api.get<ApiResponse<StockMovement[]>>(`/inventory/${productId}/movements`, { params }),
  adjust: (productId: string, data: { quantity: number; reason: string; accountId: string }) =>
    api.post(`/inventory/${productId}/adjust`, data),
};

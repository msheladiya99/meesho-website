// ─── Auth & User ────────────────────────────────────────────────────────────
export interface User {
  _id: string;
  name: string;
  email: string;
  role: 'admin' | 'manager' | 'viewer';
  allowedAccounts: string[];
  createdAt: string;
}

export interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
}

// ─── Business Account (GSTIN) ───────────────────────────────────────────────
export interface BusinessAccount {
  _id: string;
  name: string;
  gstin: string;
  tradeName: string;
  address?: string;
  phone?: string;
  email?: string;
  isActive: boolean;
  allowSharedStock?: boolean;
  sharedStockAccounts?: string[];
}

// ─── Partner ────────────────────────────────────────────────────────────────
export interface Partner {
  _id: string;
  name: string;
  email?: string;
  phone?: string;
  profitSharePercent: number;
  capitalContributed: number;
  isActive: boolean;
}

// ─── Category & Product ──────────────────────────────────────────────────────
export interface Category {
  _id: string;
  name: string;
  description?: string;
  isActive: boolean;
}

export interface Product {
  _id: string;
  name: string;
  sku: string;
  category: Category | string;
  sizeml: number;
  fragranceType?: string;
  brand?: string;
  sellingPrice: number; // in paise
  defaultPurchaseCost: number; // in paise
  boxCost?: number; // in paise (e.g. 200 = ₹2)
  stickerCost?: number; // in paise (e.g. 100 = ₹1, or 400 = ₹4 for perfume sticker)
  bagCardCost?: number; // in paise (e.g. 100 = ₹1 for POP bag + review card)
  printLabelCost?: number; // in paise (e.g. 100 = ₹1 for print label)
  packingCost?: number; // in paise (sum of packing items)
  packingPreset?: 'standard' | 'special' | 'custom' | string;
  reorderThreshold: number;
  currentStock: number;
  damagedStock?: number;
  pendingInspectionStock?: number;
  weightedAvgCost?: number; // in paise
  isActive: boolean;
  isSharedStock?: boolean;
  ownStock?: number;
}

// ─── Vendor ──────────────────────────────────────────────────────────────────
export interface Vendor {
  _id: string;
  name: string;
  company?: string;
  phone?: string;
  email?: string;
  address?: string;
  gstin?: string;
  notes?: string;
  isActive: boolean;
}

export interface OrderItem {
  product: Product | string;
  sku: string;
  quantity: number;
  sellingPrice?: number; // paise
}

// ─── Order ───────────────────────────────────────────────────────────────────
export interface Order {
  _id: string;
  businessAccount: BusinessAccount | string;
  orderDate: string;
  meeshoOrderId?: string;
  subOrderId?: string;       // Meesho Sub Order ID (used when shipping label is not available)
  shippingLabelId?: string;
  carrierName?: string;
  internalQrCode?: string;
  product: Product | string;
  sku: string;
  items?: OrderItem[];
  isCombo?: boolean;
  sellingPrice: number; // paise
  quantity: number;
  packedQuantity?: number;
  grossAmount: number; // paise
  status:
    | 'pending'
    | 'packed'
    | 'dispatched'
    | 'delivered'
    | 'cancelled'
    | 'returned'
    | 'rto_in_transit'
    | 'rto_received';
  stockDeducted?: boolean;
  packedAt?: string;
  packedBy?: User | string;
  dispatchedAt?: string;
  dispatchedBy?: User | string;
  notes?: string;
  isDeleted: boolean;
  createdAt: string;
}

// ─── Return Order ────────────────────────────────────────────────────────────
export interface ReturnOrder {
  _id: string;
  returnTransactionId?: string;
  businessAccount: BusinessAccount | string;
  returnDate: string;
  returnType?: 'customer_return' | 'rto_return';
  status?:
    | 'return_initiated'
    | 'parcel_received'
    | 'inspection_pending'
    | 'inspected'
    | 'stock_updated';
  originalOrder?: Order | string;
  meeshoOrderId?: string;
  carrierTrackingId?: string;
  scannedQrCode?: string;
  product: Product | string;
  returnedQuantity: number;
  goodQuantity?: number;
  damagedQuantity?: number;
  pendingInspectionQuantity?: number;
  originalSellingPrice: number; // paise
  returnAmount: number; // paise
  returnReason?: string;
  damageReason?: string;
  damagePhotos?: string[];
  damageResolution?: 'none' | 'repaired' | 'disposed' | 'resale_approved';
  itemCondition: 'sellable' | 'damaged' | 'opened' | 'pending_inspection';
  stockDisposition: 'restock' | 'discard' | 'pending';
  stockRestored?: boolean;
  damagedStockRestored?: boolean;
  receivedAt?: string;
  receivedBy?: User | string;
  inspectedAt?: string;
  inspectedBy?: User | string;
  operator?: User | string;
  notes?: string;
  isProcessed: boolean;
  createdAt: string;
}

// ─── Packing Record ──────────────────────────────────────────────────────────
export interface PackingRecord {
  _id: string;
  transactionId: string;
  businessAccount: BusinessAccount | string;
  order: Order | string;
  product: Product | string;
  sku: string;
  packedQuantity: number;
  scannedCode: string;
  scanType: 'internal_qr' | 'carrier_label' | 'meesho_order_id' | 'order_id' | 'manual';
  operator: User | string;
  notes?: string;
  createdAt: string;
}

// ─── Scan Exception ──────────────────────────────────────────────────────────
export interface ScanException {
  _id: string;
  businessAccount?: BusinessAccount | string;
  scannedCode: string;
  module: 'packing' | 'return';
  exceptionType:
    | 'order_not_found'
    | 'already_packed'
    | 'already_returned'
    | 'qty_exceeded'
    | 'wrong_account'
    | 'invalid_format'
    | 'system_error';
  attemptedAction?: string;
  reason?: string;
  details?: string;
  operator?: User | string;
  operatorName?: string;
  createdAt: string;
}

// ─── Stock Purchase ──────────────────────────────────────────────────────────
export type PaymentMode = 'upi' | 'bank_transfer' | 'cash' | 'cheque' | 'partner_out_of_pocket' | 'other';

export interface StockPurchasePayment {
  _id?: string;
  amount: number; // paise
  paymentDate: string;
  paidBy?: 'business' | 'partner';
  paymentMode: PaymentMode;
  paidByPartner?: Partner | string;
  referenceNumber?: string;
  notes?: string;
  recordedBy?: User | string;
  linkedExpenseId?: string;
  createdAt?: string;
}

export interface StockPurchaseItem {
  product: Product | string;
  quantityPurchased: number;
  purchasePricePerUnit: number; // paise
  totalAmount: number; // paise
}

export interface StockPurchase {
  _id: string;
  businessAccount: BusinessAccount | string;
  purchaseDate: string;
  vendor: Vendor | string;
  vendorInvoiceNumber?: string;
  totalQuantity?: number;
  purchasePricePerUnit?: number; // paise
  items?: StockPurchaseItem[];
  discount: number; // paise
  additionalCosts: number; // paise
  taxAmount: number; // paise
  totalAmount: number; // paise
  paidAmount?: number; // paise
  dueAmount?: number; // paise
  paymentStatus: 'paid' | 'partial' | 'unpaid';
  payments?: StockPurchasePayment[];
  notes?: string;
  createdAt: string;
}

export interface StockVendorDueSummary {
  vendorId: string;
  vendorName: string;
  vendorPhone?: string;
  totalPurchased: number; // paise
  totalOtherPayables?: number; // paise
  totalDebit?: number; // paise
  totalPaid: number;      // paise
  totalAdvance?: number;  // paise
  totalDue: number;       // paise
  netBalance?: number;    // paise (can be negative if advance)
  invoiceCount: number;
  payableCount?: number;
  unpaidCount: number;
  paymentsCount?: number;
}

export interface StockAccountingSummary {
  totalPurchased: number; // paise
  totalOtherPayables?: number; // paise
  totalInvoiced?: number; // paise
  totalPaid: number;      // paise
  totalAdvanceCredit?: number; // paise
  totalDue: number;       // paise
  totalPurchases: number;
  totalPayablesCount?: number;
  totalPaymentsCount?: number;
  paidCount: number;
  partialCount: number;
  unpaidCount: number;
  vendors: StockVendorDueSummary[];
}

export interface VendorPayable {
  _id: string;
  businessAccount: BusinessAccount | string;
  vendor: Vendor | string;
  payableDate: string;
  dueDate?: string;
  billNumber?: string;
  category: string;
  description: string;
  totalAmount: number; // paise
  paidAmount: number;  // paise
  dueAmount: number;   // paise
  paymentStatus: 'paid' | 'partial' | 'unpaid';
  payments?: StockPurchasePayment[];
  notes?: string;
  createdAt: string;
}

export interface VendorPaymentAllocation {
  targetType: 'StockPurchase' | 'VendorPayable';
  targetId: string;
  invoiceNumber?: string;
  amount: number; // paise
}

export interface VendorPaymentRecord {
  _id: string;
  paymentNumber?: string;
  source: 'vendor_payment' | 'legacy_bill_payment' | 'direct_bill_paid';
  canDelete: boolean;
  paymentDate: string;
  amount: number; // paise
  allocatedAmount: number;
  unallocatedAmount: number;
  vendor: { _id: string; name: string; phone?: string; company?: string } | null;
  businessAccount?: { _id: string; name: string; gstin?: string } | null;
  paidBy: 'business' | 'partner';
  paidByPartner?: { _id: string; name: string } | null;
  paymentMode: PaymentMode | string;
  referenceNumber?: string;
  notes?: string;
  allocations: VendorPaymentAllocation[];
  purchaseId?: string;
  embeddedPaymentId?: string;
}

export interface VendorLedgerEntry {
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
  debit: number;   // paise
  credit: number;  // paise
  runningBalance: number; // paise
  paidBy?: 'business' | 'partner';
  paymentMode?: PaymentMode;
  paidByPartner?: Partner | string;
  referenceNumber?: string;
  notes?: string;
  purchaseId?: string;
  payableId?: string;
  vendorPaymentId?: string;
  paymentId?: string;
  allocations?: VendorPaymentAllocation[];
  unallocatedAmount?: number;
}

export interface VendorLedgerResponse {
  vendor: {
    _id: string;
    name: string;
    phone?: string;
    company?: string;
    gstin?: string;
  };
  openingBalance?: number;
  openingDebit?: number;
  openingCredit?: number;
  totalDebit: number;   // paise
  totalCredit: number;  // paise
  allTimeTotalDebit?: number;
  allTimeTotalCredit?: number;
  closingBalance: number; // paise
  allTimeClosingBalance?: number;
  totalPurchases: number;
  totalPayables?: number;
  totalPayments?: number;
  entries: VendorLedgerEntry[];
}

// ─── Stock Movement ──────────────────────────────────────────────────────────
export interface StockMovement {
  _id: string;
  businessAccount: string;
  product: Product | string;
  movementType: 'purchase' | 'sale' | 'return_in' | 'return_out' | 'adjustment' | 'opening';
  quantity: number; // positive = in, negative = out
  referenceType?: string;
  referenceId?: string;
  reason?: string;
  runningBalance: number;
  createdAt: string;
}

// ─── Expense ─────────────────────────────────────────────────────────────────
export interface ExpenseAllocation {
  partner: Partner | string;
  amount: number; // paise
  percent: number;
}

export interface Expense {
  _id: string;
  businessAccount: BusinessAccount | string;
  expenseDate: string;
  category: string;
  description: string;
  amount: number; // paise
  paidBy: string;
  paidByPartner?: Partner | string;
  allocationMethod: string;
  allocations: ExpenseAllocation[];
  vendor?: string;
  paymentMethod?: string;
  notes?: string;
  createdAt: string;
}

// ─── Reports / Analytics ─────────────────────────────────────────────────────
export interface DashboardStats {
  totalOrderSales: number;
  totalOrders: number;
  totalQuantitySold: number;
  totalReturnedOrders: number;
  totalReturnQuantity: number;
  netSales: number;
  totalPurchaseCost: number;
  totalExpenses: number;
  estimatedGrossProfit: number;
  estimatedNetProfit: number;
  currentInventoryQty: number;
  inventoryValue: number;
  // Module 8 Cards
  pendingPacking?: number;
  packedToday?: number;
  dispatchedToday?: number;
  rtoReturns?: number;
  rtoReturnQty?: number;
  customerReturns?: number;
  customerReturnQty?: number;
  goodStockRecovered?: number;
  damagedStock?: number;
  returnsAwaitingInspection?: number;
}

// ─── API ──────────────────────────────────────────────────────────────────────
export interface ApiResponse<T> {
  success: boolean;
  data: T;
  message?: string;
  total?: number;
  page?: number;
  limit?: number;
}

export interface PaginationParams {
  page?: number;
  limit?: number;
  search?: string;
  startDate?: string;
  endDate?: string;
  accountId?: string;
  productId?: string;
  categoryId?: string;
}

// ─── UI ───────────────────────────────────────────────────────────────────────
export type DateRange = {
  startDate: string;
  endDate: string;
};

export type AccountFilter = 'all' | string;

export const EXPENSE_CATEGORIES = [
  'Perfume Stock Purchase',
  'Packaging',
  'Shipping',
  'Meesho Fees',
  'Return Shipping',
  'Advertising',
  'Meesho Ads',
  'Marketing',
  'Website & Software',
  'Travel',
  'Office Expenses',
  'Miscellaneous',
] as const;

export type ExpenseCategory = typeof EXPENSE_CATEGORIES[number];

// ─── Perfume Performance Analytics ───────────────────────────────────────────
export interface PerfumePerformance {
  _id: string;
  name: string;
  sku: string;
  category?: string;
  sizeml?: number;
  fragranceType?: string;
  brand?: string;
  currentStock: number;
  isSharedStock: boolean;
  defaultPurchaseCost: number;
  boxCost?: number;
  stickerCost?: number;
  bagCardCost?: number;
  printLabelCost?: number;
  packingCost?: number;
  totalUnitCost?: number;
  sellingPrice: number;
  soldCount: number;
  directSoldCount: number;
  comboSoldCount: number;
  soldOrdersCount: number;
  salesRevenue: number;
  returnCount: number;
  customerReturnCount: number;
  rtoReturnCount: number;
  damagedReturnCount: number;
  returnAmount: number;
  netSoldCount: number;
  returnRate: number;
  netRevenue: number;
  totalCost?: number;
  estimatedProfit?: number;
}

export interface PerfumePerformanceSummary {
  totalSoldUnits: number;
  totalReturnUnits: number;
  totalNetSoldUnits: number;
  totalSalesRevenue: number;
  totalReturnAmount: number;
  totalNetRevenue: number;
  totalStockUnits: number;
  overallReturnRate: number;
  totalPerfumes: number;
}

// ─── Customer Return Charges ──────────────────────────────────────────────────
export type ChargeCalculationType = 'fixed_order' | 'fixed_unit' | 'percentage';
export type HandlingCalculationType = 'fixed_order' | 'fixed_unit';
export type ReturnChargeStatus = 'applied' | 'reversed' | 'adjusted';

export interface CustomerReturnChargeSettings {
  _id?: string;
  isEnabled: boolean;
  calculationType: ChargeCalculationType;
  chargeAmount: number; // in paise
  percentageRate: number; // e.g. 5
  hasHandlingCharge: boolean;
  handlingCalculationType: HandlingCalculationType;
  handlingChargeAmount: number; // in paise
  effectiveFrom: string;
  businessAccountScope: 'all' | 'selected';
  applicableAccounts: string[] | BusinessAccount[];
  categoryScope: 'all' | 'selected';
  applicableCategories: string[] | Category[];
  settingsVersion: number;
  notes?: string;
  updatedBy?: User;
  createdAt?: string;
  updatedAt?: string;
}

export interface CustomerReturnCharge {
  _id: string;
  transactionId: string;
  order: Order | string;
  returnOrder?: string;
  businessAccount: BusinessAccount;
  product: Product;
  sku: string;
  productName?: string;
  category?: Category;
  orderDate: string;
  returnDate: string;
  returnedQuantity: number;
  originalOrderValue: number; // paise
  chargeType: ChargeCalculationType;
  appliedRate: number;
  baseCharge: number; // paise
  handlingCharge: number; // paise
  totalCharge: number; // paise
  transactionType: 'customer_return_charge';
  status: ReturnChargeStatus;
  reversalReason?: string;
  settingsVersion: number;
  calculationTimestamp: string;
  calculationDetails?: string;
  createdBy?: User;
}

export interface PnLData {
  basis?: 'accrual' | 'cash';
  reconciliationGap?: number;
  cashBasisSummary?: {
    bankSales: number;
    returnsDeductions: number;
    adsRecovery: number;
    programCosts: number;
    otherDeductions: number;
    programBenefits: number;
    referralEarnings: number;
    otherCompensation: number;
    netBankSettlement: number;
    costOfGoodsSold: number;
    packingCharges: number;
    operatingExpenses: number;
    netBankProfit: number;
    profitMargin: number;
  };
  accrualBasisSummary?: {
    grossOrderValue: number;
    netSales: number;
    cogs: number;
    packing: number;
    operatingExpenses: number;
    operatingProfit: number;
  };
  grossOrderValue: number;
  totalSales: number;
  salesCancellations: number;
  returnsRefunds: number;
  salesReturns: number;
  netSales: number;
  totalOrdersCount?: number;
  totalUnitsSold?: number;
  costOfGoodsSold: number;
  purchaseCost?: number;
  totalPurchaseCost?: number;
  totalBoxCost?: number;
  totalStickerCost?: number;
  totalBagCardCost?: number;
  totalPrintLabelCost?: number;
  totalPackingCharges?: number;
  totalPurchaseAndPackingCost?: number;
  grossProfit: number;
  meeshoFees: number;
  shippingCosts: number;
  advertising: number;
  totalCustomerReturnCharges: number;
  totalCustomerReturnHandlingCharges: number;
  totalCustomerReturnExpenses: number;
  totalRtoCharges: number;
  otherExpenses: number;
  totalOperatingExpenses: number;
  operatingProfit: number;
  netProfit: number;
  profitMargin: number;
  adSpendList?: Array<{
    _id: string;
    expenseDate: string;
    category: string;
    description: string;
    amount: number;
    paidBy: string;
    paidByPartner?: { _id: string; name: string } | string;
    vendor?: string;
    paymentMethod?: string;
    notes?: string;
    businessAccount?: { _id: string; name: string; gstin: string } | string;
  }>;
  partnerPnL?: Array<{
    _id: string;
    name: string;
    email?: string;
    phone?: string;
    profitSharePercent: number;
    capitalContributed?: number;
    netSalesShare: number;
    purchaseAndPackingShare: number;
    grossProfitShare: number;
    adSpendShare: number;
    customerReturnsShare: number;
    operatingExpensesShare: number;
    netProfitShare: number;
    expensesPaid: number;
    expensesAllocated: number;
    expenseBalance: number;
    netReceivable: number;
  }>;
}

// ─── Payments & Settlements (Meesho Style) ──────────────────────────────────
export type PaymentStatus = 'completed' | 'upcoming' | 'unscheduled';

export interface PaymentDaySummary {
  _id: string;
  paymentDate: string;
  displayDate: string;
  formattedAmount: string;
  rawAmount: number;
  netAmount: number;
  ordersAmount: number;
  adsCost: number;
  programCost: number;
  programBenefits: number;
  referralEarnings: number;
  neftId?: string;
  bankName?: string;
  status: PaymentStatus;
  subOrdersCount?: number;
}

export interface PaymentDashboardData {
  upcoming: {
    totalAmount: number;
    formattedTotal: string;
    days: PaymentDaySummary[];
    selectedDay?: PaymentDaySummary;
  };
  completed: {
    totalAmount: number;
    formattedTotal: string;
    days: PaymentDaySummary[];
    selectedDay?: PaymentDaySummary;
  };
  unscheduled: {
    count: number;
    estimatedAmount: number;
    formattedAmount: string;
    description: string;
  };
  recentCredits: Array<{
    amount: number;
    formattedAmount: string;
    date: string;
    displayDate: string;
    neftId?: string;
  }>;
}

export type ReconciliationMatchStatus =
  | 'matched'
  | 'unmatched_order'
  | 'underpaid'
  | 'wrongful_return_deduction';

export interface PaymentOrderRef {
  subOrderId: string;
  orderId?: string;
  saleAmount?: number;
  returnAmount?: number;
  shippingOrWeightDeduction?: number;
  netAmount?: number;
  matchStatus?: ReconciliationMatchStatus;
  weightDiscrepancy?: boolean;
  discrepancyReason?: string;
  expectedReceivable?: number;
}

export interface UnsettledOrder {
  orderId: string;
  subOrderId: string;
  orderDate: string;
  sku: string;
  productName?: string;
  grossAmount: number; // paise
  sellingPrice: number; // paise
  quantity: number;
  status: string;
  carrierName?: string;
  shippingLabelId?: string;
  daysOverdue: number;
}

export interface PaymentDiscrepancy {
  subOrderId: string;
  paymentId?: string;
  neftId?: string;
  paymentDate?: string;
  orderId?: string;
  matchStatus: ReconciliationMatchStatus;
  weightDiscrepancy: boolean;
  discrepancyReason: string;
  saleAmount: number;
  returnAmount: number;
  shippingOrWeightDeduction: number;
  netAmount: number;
  expectedReceivable: number;
  discrepancyAmount: number; // paise
}

export interface ReconciliationSummary {
  totalExpectedReceivable: number; // paise
  totalSettledBankCash: number; // paise
  totalDiscrepancyAmount: number; // paise
  unsettledOrdersCount: number;
  unsettledOrdersAmount: number; // paise
  wrongfulReturnsCount: number;
  weightDiscrepanciesCount: number;
}

export interface ReconciliationData {
  summary: ReconciliationSummary;
  unsettledOrders: UnsettledOrder[];
  discrepancies: PaymentDiscrepancy[];
}

export interface Payment {
  _id: string;
  businessAccount: BusinessAccount | string;
  paymentDate: string;
  status: PaymentStatus;
  neftId?: string;
  bankName?: string;
  bankAccountNumber?: string;
  ordersAmount: number; // paise
  salesAmount?: number;
  returnsDeduction?: number;
  adsCost: number;
  programCost: number;
  otherRecovery: number;
  programBenefits: number;
  referralEarnings: number;
  otherCompensation: number;
  netAmount: number;
  ordersCount?: number;
  subOrderIds?: string[];
  orderRefs?: PaymentOrderRef[];
  notes?: string;
  rawSource: 'manual' | 'sheet_import' | 'auto_calculated';
  createdAt: string;
  updatedAt: string;
}



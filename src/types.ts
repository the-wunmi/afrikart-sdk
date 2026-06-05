export type Currency = "NGN" | "USD" | "GBP" | "EUR" | "GHS" | "KES" | (string & {});

export interface Paginated<T> {
  results: T[];
  total: number;
  page?: number;
  limit?: number;
}

export type PaymentStatus = "pending" | "successful" | "failed";

export interface Payment {
  id: string;
  reference: string;
  amount: number;
  currency: Currency;
  fee: number;
  vat: number;
  feeBearer: string;
  metadata?: Record<string, unknown>;
  customer: { name: string; email: string };
  redirectUrl: string | null;
  status: PaymentStatus;
  paymentDestination: string;
  virtualAccount?: {
    bankName: string;
    accountName: string;
    accountNumber: string;
    bankCode: string;
    expiresAt: string;
  };
  createdAt: string;
  updatedAt: string;
  channel?: string;
  amountReceived?: number;
}

export interface AccountResolution {
  accountNumber: string;
  bankCode: string;
  accountName: string;
  bankName: string;
  currency: Currency;
  resolved: boolean;
}

export type PayoutStatus = "processing" | "successful" | "failed";

export interface Payout {
  id: string;
  reference: string;
  customerReference: string | null;
  amountCharged: number;
  amountReceived: number;
  sourceCurrency: Currency;
  destinationCurrency: Currency;
  fee: number;
  rate: number;
  narration: string;
  paymentScheme: string;
  paymentDestination: string;
  recipient: { name: string; accountNumber: string; bankCode: string; email?: string };
  status: PayoutStatus;
  reason: string;
  quoteReference: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Quote {
  sourceCurrency: Currency;
  destinationCurrency: Currency;
  sourceAmount: number;
  destinationAmount: number;
  action: string;
  transactionType: string;
  fee: number;
  rate: number;
  amountToCharge: number;
  amountToReceive: number;
  reference: string;
  expireAt: string;
}

export interface Conversion {
  id: string;
  quoteReference: string;
  sourceCurrency: Currency;
  destinationCurrency: Currency;
  sourceAmount: number;
  destinationAmount: number;
  rate: number;
  fee: number;
  status: "successful";
  createdAt: string;
  updatedAt: string;
}

export interface Chargeback {
  id: string;
  paymentReference: string;
  paymentId: string;
  amount: number;
  currency: Currency;
  reason: string;
  status: "open" | string;
  deadline: string;
  createdAt: string;
  updatedAt: string;
}


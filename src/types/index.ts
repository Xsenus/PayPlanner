import type { CompanyDocumentImagePrintDefaults } from './documentImagePrint';
import type { TaskJournalStatus } from '../utils/taskJournalStore';

export type PaymentStatus = 'Pending' | 'Completed' | 'Overdue' | 'Cancelled' | 'Processing';
export type PaymentOverpaymentHandling = 'Advance' | 'NextInstallment' | 'Refund';
export type InvoiceWorkflowStatus =
  | 'Draft'
  | 'NotSigned'
  | 'RequiresClientSignature'
  | 'OnApproval'
  | 'Approved'
  | 'ApprovalRejected'
  | 'NeedsCorrection'
  | 'OnSigning'
  | 'SignedByClient'
  | 'Paid'
  | 'PartiallyPaid'
  | 'Overdue'
  | 'Cancelled';

export type AddressType = 'Registration' | 'Actual' | 'Legal' | 'Other';

export interface AddressRecord {
  id: number;
  type: number;
  value: string;
  unrestrictedValue?: string | null;
  postalCode?: string | null;
  country?: string | null;
  regionWithType?: string | null;
  areaWithType?: string | null;
  cityWithType?: string | null;
  settlementWithType?: string | null;
  streetWithType?: string | null;
  house?: string | null;
  flat?: string | null;
  fiasId?: string | null;
  kladrId?: string | null;
  geoLat?: string | null;
  geoLon?: string | null;
  isPrimary: boolean;
  clientId?: number | null;
  legalEntityId?: number | null;
  createdAt: string;
  updatedAt?: string | null;
}

export interface ClientReferenceItem {
  id: number;
  code: string;
  name: string;
}

export interface ClientPassport {
  id: number;
  clientId: number;
  series?: string | null;
  number?: string | null;
  issuedBy?: string | null;
  issuedAt?: string | null;
  departmentCode?: string | null;
  birthPlacePassport?: string | null;
  birthPlaceFias?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  isPrimary: boolean;
  createdAt: string;
  updatedAt?: string | null;
}

export interface ClientPassportInput {
  series?: string | null;
  number?: string | null;
  issuedBy?: string | null;
  issuedAt?: string | null;
  departmentCode?: string | null;
  birthPlacePassport?: string | null;
  birthPlaceFias?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
}

export interface PowerOfAttorney {
  id: number;
  clientId: number;
  number: string;
  issuedAt: string;
  validUntil?: string | null;
  issuer?: string | null;
  notes?: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt?: string | null;
}

export interface PowerOfAttorneyInput {
  number: string;
  issuedAt: string;
  validUntil?: string | null;
  issuer?: string | null;
  notes?: string | null;
  isActive: boolean;
}

export interface LegalEntityClientLink {
  id: number;
  name: string;
  phone?: string | null;
  email?: string | null;
  isActive: boolean;
}

export interface RelatedDocumentLink {
  id: number;
  label: string;
  secondaryLabel?: string | null;
  clientId?: number | null;
  legalEntityId?: number | null;
  type?: PaymentKind | string | null;
  date?: string | null;
  amount?: number | null;
}

/** Состояние профиля собственной компании. */
export type CompanyProfileStatus = 'Draft' | 'Active' | 'Archived';

export type CompanyBranchKind = 'Branch' | 'Office' | 'Point' | 'Direction';

/** Филиал, офис, точка или направление собственной компании; пустые поля наследуются от компании. */
export interface CompanyBranch {
  editVersion?: string | null;
  id: number;
  legalEntityId: number;
  kind: CompanyBranchKind;
  name: string;
  code?: string | null;
  status: 'Active' | 'Archived';
  kpp?: string | null;
  address?: string | null;
  bankAccountId?: string | null;
  signerJson?: string | null;
  notes?: string | null;
  createdAt: string;
  updatedAt?: string | null;
}

export type BankAccountStatus = 'Open' | 'Limited' | 'Preliminary' | 'Closed' | 'Unavailable' | 'Pending' | 'NotFoundInBank';

export interface BankAccountItem {
  id: number;
  externalAccountId: string;
  accountNumber: string;
  bik?: string | null;
  currency: string;
  status: BankAccountStatus;
  isHidden: boolean;
  isDefault: boolean;
  statementsEnabled: boolean;
  statusChangedAt?: string | null;
  statementWatermark?: string | null;
  lastStatementSyncAt?: string | null;
  lastError?: string | null;
}

export interface BankConnectionItem {
  id: number;
  legalEntityId: number;
  provider: string;
  status: 'Active' | 'TokenExpiring' | 'ReauthRequired' | 'AuthError' | 'Disconnected';
  lastError?: string | null;
  lastAccountsSyncAt?: string | null;
  accounts: BankAccountItem[];
}

export interface BankStatementRun {
  status: 'Success' | 'Partial' | 'Error';
  succeeded: number;
  total: number;
  accounts: Array<{ accountId: number; inserted: number; updated: number; error?: string | null; batchId?: number | null }>;
}

export interface BankStatementPeriodRequest {
  requestId: string;
  from: string;
  to: string;
}

export interface BankSyncLogItem {
  id: number;
  accountId?: number | null;
  kind: string;
  periodFrom?: string | null;
  periodTo?: string | null;
  result: string;
  operationsCount: number;
  error?: string | null;
  createdAt: string;
}

export interface BankSyncLogPage {
  total: number;
  page: number;
  pageSize: number;
  items: BankSyncLogItem[];
}

export interface TaxRegisterEntryItem {
  id: number;
  legalEntityId: number;
  operationDate: string;
  type: 'Income' | 'Expense' | 'Correction';
  direction: 'Income' | 'Expense';
  amount: number;
  sign: 1 | -1;
  status: 'Draft' | 'Approved' | 'Archived';
  documentRef?: string | null;
  documentId?: number | null;
  description?: string | null;
  category?: string | null;
  bankStatementOperationId?: number | null;
  correctsEntryId?: number | null;
  correctedByEntryId?: number | null;
  correctionReason?: string | null;
  approvedAt?: string | null;
}

export interface TaxRegisterEntryPage {
  total: number;
  page: number;
  pageSize: number;
  items: TaxRegisterEntryItem[];
}

export interface TaxRegisterBook {
  legalEntityId: number;
  year: number;
  isClosed: boolean;
  totals: { income: number; expense: number; taxBase: number; entries: number };
  entries: TaxRegisterEntryItem[];
  page: number;
  pageSize: number;
}

export interface TaxRegisterJournalItem {
  eventId: number;
  entryId: number;
  action: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  userId: number;
  comment?: string | null;
  createdAt: string;
  direction: 'Income' | 'Expense';
  signedAmount: number;
  documentRef?: string | null;
}

export interface TaxRegisterJournalPage {
  total: number;
  page: number;
  pageSize: number;
  items: TaxRegisterJournalItem[];
}

export interface TaxRegisterEntryInput {
  legalEntityId: number;
  type: 'Income' | 'Expense';
  operationDate: string;
  amount: number;
  documentRef?: string;
  documentId?: number;
  description?: string;
  category?: string;
}

export type SalesRequestSource = 'Call' | 'Max' | 'Avito' | 'Site' | 'Other';
export type SalesRequestType = 'New' | 'Fixed' | 'PerCase';
export type SalesRequestFinalKind = 'None' | 'Success' | 'Failure';

export interface SalesRequestItem {
  id: number;
  createdAt: string;
  source: SalesRequestSource;
  clientId: number;
  clientName: string;
  clientPhone: string;
  clientCaseId?: number | null;
  linkedCaseWasClosed: boolean;
  type: SalesRequestType;
  summary: string;
  statusId: number;
  statusEnteredAt: string;
  responsibleUserId: number;
  amount?: number | null;
  comment?: string | null;
  finalKind: SalesRequestFinalKind;
  closedAt?: string | null;
  paidPaymentId?: number | null;
  resultClientCaseId?: number | null;
  version: number;
  slaDueAt?: string | null;
}

export interface SalesRequestStatusItem {
  id: number;
  key: string;
  title: string;
  sortOrder: number;
  finalKind: SalesRequestFinalKind;
  autoAdvanceToStatusId?: number | null;
  slaMinutes?: number | null;
  rules: Array<{ id: number; title: string; assigneeUserId?: number | null; dueInMinutes: number; amountGreaterThan?: number | null; source?: string | null; requestType?: string | null }>;
}

export interface SalesRequestPage {
  total: number;
  page: number;
  pageSize: number;
  items: SalesRequestItem[];
}

export interface SalesRequestDetail {
  request: SalesRequestItem;
  tasks: Array<{
    id: number;
    title: string;
    status: TaskJournalStatus;
    assigneeUserId?: number | null;
    assigneeName: string;
    dueAt: string;
    canOpen?: boolean;
  }>;
  events: Array<{ id: number; kind: string; fromStatusId?: number | null; toStatusId?: number | null; userId?: number | null; comment?: string | null; createdAt: string }>;
}

export interface SalesRequestClientOption {
  id: number;
  name: string;
  phone: string;
  email: string;
  casesCount: number;
}

export interface SalesRequestClientCaseOption {
  id: number;
  caseNumber: string;
  title: string;
  status: string;
  lastActivityAt?: string | null;
  lawyerName?: string | null;
  contractMode: 'Fixed' | 'Actual' | 'Mixed' | 'None';
}

export interface SalesRequestClientCasePage {
  items: SalesRequestClientCaseOption[];
  hasMore: boolean;
}

export interface SalesRequestCreateInput {
  source: SalesRequestSource;
  type?: SalesRequestType;
  responsibleUserId?: number;
  clientId?: number;
  newClientName?: string;
  newClientPhone?: string;
  newClientEmail?: string;
  clientCaseId?: number;
  summary: string;
  amount?: number;
  comment?: string;
}

export interface SalesRequestReport {
  total: number;
  succeeded: number;
  failed: number;
  inProgress: number;
  conversionPercent: number;
  wonAmount: number;
  lostAmount: number;
  bySource: Array<{ source: string; total: number; succeeded: number; conversionPercent: number }>;
  lossByStage: Array<{ stage: string; count: number; lostAmount: number }>;
}

export interface RequisitesIssue {
  field: string;
  message: string;
}

export interface RequisitesCheck {
  legalEntityId: number;
  issues: RequisitesIssue[];
}

export interface OwnCompanyOption {
  id: number;
  shortName: string;
  isDefault: boolean;
  branches: Array<{ id: number; name: string; kind: CompanyBranchKind }>;
}

export interface DocumentSellerSelection {
  companyId: number | null;
  branchId: number | null;
  frozen: boolean;
}

export interface CompanyBranchInput {
  expectedVersion?: string | null;
  kind: CompanyBranchKind;
  name: string;
  code?: string | null;
  status?: 'Active' | 'Archived';
  kpp?: string | null;
  address?: string | null;
  bankAccountId?: string | null;
  signerJson?: string | null;
  notes?: string | null;
}

export interface LegalEntitySummary {
  id: number;
  shortName: string;
  fullName?: string | null;
  inn?: string | null;
  kpp?: string | null;
  ogrn?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  director?: string | null;
  responsibleUserId?: number | null;
  responsibleUserName?: string | null;
  clientStatusId?: number | null;
  clientStatus?: ClientStatus | null;
  isClientAndSupplier?: boolean;
  country?: string | null;
  baseCurrency?: string | null;
  serviceLanguage?: string | null;
  organizationForm?: string | null;
  timezone?: string | null;
  taxSystem?: string | null;
  taxSystemMode?: string | null;
  incomeTaxRate?: string | null;
  incomeExpenseTaxRate?: string | null;
  vatWithoutVat?: boolean | null;
  okved?: string | null;
  okpo?: string | null;
  okato?: string | null;
  oktmo?: string | null;
  okogu?: string | null;
  okfs?: string | null;
  okopf?: string | null;
  pfr?: string | null;
  fss?: string | null;
  charterCapital?: string | null;
  taxRegistrationDate?: string | null;
  taxOfficeCode?: string | null;
  taxRegion?: string | null;
  ifnsName?: string | null;
  taxOfficePhone?: string | null;
  treasuryInn?: string | null;
  treasuryKpp?: string | null;
  treasuryRecipientName?: string | null;
  treasuryBankBik?: string | null;
  treasuryBankName?: string | null;
  treasuryAccountNumber?: string | null;
  treasuryCorrAccountNumber?: string | null;
  treasuryKbk?: string | null;
  bankAccountsJson?: string | null;
  cashRegistersJson?: string | null;
  cardsJson?: string | null;
  requisitesEnglishJson?: string | null;
  logoDataUrl?: string | null;
  sealDataUrl?: string | null;
  directorSignatureDataUrl?: string | null;
  documentDirectorJson?: string | null;
  chiefAccountantJson?: string | null;
  contactPhonesJson?: string | null;
  contactEmailsJson?: string | null;
  notes?: string | null;
  profileStatus?: CompanyProfileStatus;
  clientsCount: number;
  casesCount?: number;
  contractsCount?: number;
  invoicesCount?: number;
  actsCount?: number;
  paymentsCount?: number;
  relatedCases?: RelatedDocumentLink[];
  relatedContracts?: RelatedDocumentLink[];
  relatedInvoices?: RelatedDocumentLink[];
  relatedActs?: RelatedDocumentLink[];
  relatedPayments?: RelatedDocumentLink[];
  createdAt: string;
  updatedAt?: string | null;
  auditCreatedByUserId?: number | null;
  auditCreatedByUserName?: string | null;
  auditUpdatedAt?: string | null;
  auditUpdatedByUserId?: number | null;
  auditUpdatedByUserName?: string | null;
  auditIsDeleted?: boolean;
  auditDeletedAt?: string | null;
  auditDeletedByUserId?: number | null;
  auditDeletedByUserName?: string | null;
  clients?: LegalEntityClientLink[];
  addresses?: AddressRecord[];
}

export interface LegalEntityDetail extends LegalEntitySummary {
  /** Принадлежность из той же авторизованной загрузки карточки; старые ответы могут не содержать поля. */
  isOwnCompany?: boolean | null;
  profileEditVersion?: string | null;
  clients: LegalEntityClientLink[];
  documentImagePrintDefaults?: CompanyDocumentImagePrintDefaults | null;
  documentImagePrintDefaultsInvalid?: boolean;
  documentImagePrintDefaultsVersion?: string | null;
}

export interface LegalEntitySuggestion {
  shortName: string;
  fullName?: string | null;
  inn?: string | null;
  kpp?: string | null;
  ogrn?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  director?: string | null;
}

export interface LegalEntityDadataDetails {
  shortName: string;
  fullName?: string | null;
  inn?: string | null;
  kpp?: string | null;
  ogrn?: string | null;
  opfShort?: string | null;
  opfFull?: string | null;
  status?: string | null;
  registrationDate?: string | null;
  liquidationDate?: string | null;
  okved?: string | null;
  okvedType?: string | null;
  branchCount?: number | null;
  director?: string | null;
  directorPost?: string | null;
  address?: string | null;
  addressUnrestricted?: string | null;
  country?: string | null;
  regionWithType?: string | null;
  areaWithType?: string | null;
  cityWithType?: string | null;
  settlementWithType?: string | null;
  streetWithType?: string | null;
  house?: string | null;
  flat?: string | null;
  postalCode?: string | null;
  fiasId?: string | null;
  kladrId?: string | null;
  geoLat?: string | null;
  geoLon?: string | null;
  okato?: string | null;
  oktmo?: string | null;
  okpo?: string | null;
  okogu?: string | null;
  okfs?: string | null;
  taxSystem?: string | null;
  phones?: string[];
  emails?: string[];
}

export interface BankDirectoryItem {
  id: number;
  name: string;
  bik?: string | null;
  correspondentAccount?: string | null;
  city?: string | null;
  isForeign: boolean;
  createdAt: string;
  updatedAt?: string | null;
}

export interface LegalEntityBankAccount {
  /** Стабильный идентификатор счёта; присваивает сервер при сохранении компании. */
  id?: string;
  bankId?: number | null;
  bank: string;
  name: string;
  bik: string;
  currency: string;
  accountNumber: string;
  accountType: string;
  corrAccountNumber?: string | null;
  city?: string | null;
  isForeignBank?: boolean | null;
  /** Основной активный счёт компании (на сервере такой счёт ровно один). */
  isPrimary?: boolean;
  /** Архивный счёт не выбирается в документах и не может быть основным. */
  isArchived?: boolean;
}

export interface LegalEntityCashRegister {
  name: string;
  currency: string;
  access?: string | null;
  accountType?: string | null;
  isPrimary?: boolean | null;
  isClosed?: boolean | null;
  accountingEnabled?: boolean | null;
}

export interface LegalEntityCard {
  bankId?: number | null;
  number: string;
  bank: string;
  currency: string;
  holder: string;
  name?: string | null;
  bik?: string | null;
  corrAccountNumber?: string | null;
  city?: string | null;
  access?: string | null;
  accountingEnabled?: boolean | null;
}

export interface LegalEntityAddressInput {
  type: string | number;
  value: string;
  unrestrictedValue?: string | null;
  postalCode?: string | null;
  country?: string | null;
  regionWithType?: string | null;
  areaWithType?: string | null;
  cityWithType?: string | null;
  settlementWithType?: string | null;
  streetWithType?: string | null;
  house?: string | null;
  flat?: string | null;
  fiasId?: string | null;
  kladrId?: string | null;
  geoLat?: string | null;
  geoLon?: string | null;
  isPrimary?: boolean;
}

export interface LegalEntityInput {
  profileEditVersion?: string | null;
  formRequirementsSection?: string | null;
  shortName: string;
  fullName?: string | null;
  inn?: string | null;
  kpp?: string | null;
  ogrn?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  director?: string | null;
  responsibleUserId?: number | null;
  clientStatusId?: number | null;
  isClientAndSupplier?: boolean;
  country?: string | null;
  baseCurrency?: string | null;
  serviceLanguage?: string | null;
  organizationForm?: string | null;
  timezone?: string | null;
  taxSystem?: string | null;
  taxSystemMode?: string | null;
  incomeTaxRate?: string | null;
  incomeExpenseTaxRate?: string | null;
  vatWithoutVat?: boolean | null;
  okved?: string | null;
  okpo?: string | null;
  okato?: string | null;
  oktmo?: string | null;
  okogu?: string | null;
  okfs?: string | null;
  okopf?: string | null;
  pfr?: string | null;
  fss?: string | null;
  charterCapital?: string | null;
  taxRegistrationDate?: string | null;
  taxOfficeCode?: string | null;
  taxRegion?: string | null;
  ifnsName?: string | null;
  taxOfficePhone?: string | null;
  treasuryInn?: string | null;
  treasuryKpp?: string | null;
  treasuryRecipientName?: string | null;
  treasuryBankBik?: string | null;
  treasuryBankName?: string | null;
  treasuryAccountNumber?: string | null;
  treasuryCorrAccountNumber?: string | null;
  treasuryKbk?: string | null;
  bankAccountsJson?: string | null;
  cashRegistersJson?: string | null;
  cardsJson?: string | null;
  requisitesEnglishJson?: string | null;
  logoDataUrl?: string | null;
  sealDataUrl?: string | null;
  directorSignatureDataUrl?: string | null;
  logoChanged?: boolean | null;
  sealChanged?: boolean | null;
  directorSignatureChanged?: boolean | null;
  documentImagePrintDefaults?: CompanyDocumentImagePrintDefaults | null;
  documentImagePrintDefaultsChanged?: boolean;
  documentImagePrintDefaultsVersion?: string;
  documentDirectorJson?: string | null;
  chiefAccountantJson?: string | null;
  contactPhonesJson?: string | null;
  contactEmailsJson?: string | null;
  notes?: string | null;
  profileStatus?: CompanyProfileStatus;
  addresses?: LegalEntityAddressInput[];
  clientIds: number[];
}

/** Вложенные реквизиты в ответе клиента не содержат счётчик связанных клиентов.
 * Полный список/карточка организаций по-прежнему возвращают LegalEntitySummary. */
export type ClientLegalEntityReference = Omit<LegalEntitySummary, 'clientsCount'> & {
  clientsCount?: number;
};

export interface Client {
  id: number;
  name: string;
  email: string;
  phone: string;
  company: string;
  address: string;
  notes: string;
  createdAt: string;
  auditCreatedByUserId?: number | null;
  auditCreatedByUserName?: string | null;
  auditUpdatedAt?: string | null;
  auditUpdatedByUserId?: number | null;
  auditUpdatedByUserName?: string | null;
  auditIsDeleted?: boolean;
  auditDeletedAt?: string | null;
  auditDeletedByUserId?: number | null;
  auditDeletedByUserName?: string | null;
  isActive: boolean;
  legalEntityId?: number | null;
  legalEntity?: ClientLegalEntityReference | null;
  responsibleUserId?: number | null;
  responsibleUserName?: string | null;
  clientStatusId?: number | null;
  clientStatus?: ClientStatus | null;
  isClientAndSupplier?: boolean;
  cases?: ClientCase[];
  contracts?: Contract[];
  casesCount?: number;
  contractsCount?: number;
  invoicesCount?: number;
  actsCount?: number;
  paymentsCount?: number;
  relatedCases?: RelatedDocumentLink[];
  relatedContracts?: RelatedDocumentLink[];
  relatedInvoices?: RelatedDocumentLink[];
  relatedActs?: RelatedDocumentLink[];
  relatedPayments?: RelatedDocumentLink[];
  addresses?: AddressRecord[];
}

export interface ClientInput {
  name: string;
  email: string;
  phone: string;
  company: string;
  address: string;
  notes: string;
  isActive: boolean;
  legalEntityId?: number | null;
  responsibleUserId?: number | null;
  clientStatusId?: number | null;
  isClientAndSupplier?: boolean;
}

export interface DadataAddressSuggestion {
  value: string;
  unrestrictedValue?: string | null;
  postalCode?: string | null;
  fiasId?: string | null;
  kladrId?: string | null;
  geoLat?: string | null;
  geoLon?: string | null;
  regionWithType?: string | null;
  areaWithType?: string | null;
  cityWithType?: string | null;
  settlementWithType?: string | null;
  streetWithType?: string | null;
  house?: string | null;
  flat?: string | null;
}

export interface CleanedAddress {
  source?: string | null;
  result: string;
  postalCode?: string | null;
  country?: string | null;
  countryIsoCode?: string | null;
  federalDistrict?: string | null;
  regionWithType?: string | null;
  areaWithType?: string | null;
  cityWithType?: string | null;
  settlementWithType?: string | null;
  streetWithType?: string | null;
  house?: string | null;
  block?: string | null;
  flat?: string | null;
  fiasId?: string | null;
  fiasLevel?: string | null;
  kladrId?: string | null;
  okato?: string | null;
  oktmo?: string | null;
  taxOffice?: string | null;
  taxOfficeLegal?: string | null;
  geoLat?: string | null;
  geoLon?: string | null;
  qc?: number | null;
  qcComplete?: number | null;
  qcHouse?: number | null;
  qcGeo?: number | null;
  unparsedParts?: string | null;
  timezone?: string | null;
}

export interface ClientCase {
  id: number;
  hasCompletePaymentVisibility?: boolean | null;
  clientId?: number | null;
  legalEntityId?: number | null;
  client?: Client | null;
  legalEntity?: LegalEntitySummary | null;
  registryContractNumbers?: string[];
  caseNumber?: string | null;
  caseType?: string | null;
  stage?: string | null;
  responsibleUserId?: number | null;
  responsibleUserName?: string | null;
  responsibleUser?: { id: number; fullName?: string | null; email?: string | null } | null;
  startDate?: string | null;
  dueDate?: string | null;
  feeAmount?: number;
  priority?: string | null;
  courtName?: string | null;
  ourCourtRole?: 'claimant' | 'respondent' | 'third-party' | '' | null;
  courtClaimAmount?: number | null;
  courtAwardedAmount?: number | null;
  courtStateFeeAmount?: number | null;
  clearCourtClaimAmount?: boolean;
  clearCourtAwardedAmount?: boolean;
  clearCourtStateFeeAmount?: boolean;
  courtCaseNumber?: string | null;
  judicialUid?: string | null;
  courtUrl?: string | null;
  courtSyncMonitoringEnabled?: boolean;
  nextHearingAt?: string | null;
  nextHearingConfirmedForAt?: string | null;
  nextHearingConfirmedAt?: string | null;
  nextHearingConfirmedByUserId?: number | null;
  nextHearingConfirmedByName?: string | null;
  nextHearingAllDay?: boolean;
  nextHearingOutcome?: 'postponed' | 'considered' | 'interim' | null;
  claimant?: string | null;
  claimantInn?: string | null;
  claimantOgrn?: string | null;
  defendant?: string | null;
  defendantInn?: string | null;
  defendantOgrn?: string | null;
  thirdParties?: string | null;
  representatives?: string | null;
  judgeName?: string | null;
  courtroom?: string | null;
  courtSecretaryContacts?: string | null;
  claimFiledAt?: string | null;
  courtRegisteredAt?: string | null;
  clearCourtRegisteredAt?: boolean;
  courtDecisionAt?: string | null;
  courtDecisionEffectiveAt?: string | null;
  clearCourtDecisionEffectiveAt?: boolean;
  executiveWritReceivedAt?: string | null;
  clearExecutiveWritReceivedAt?: boolean;
  executiveWritSubmittedAt?: string | null;
  executiveWritSubmittedTo?: 'fssp' | 'bank' | '' | null;
  clearExecutiveWritSubmission?: boolean;
  appealDeadlineAt?: string | null;
  cassationDeadlineAt?: string | null;
  motionDeadlineAt?: string | null;
  objectionDeadlineAt?: string | null;
  documentsSummary?: string | null;
  eventHistory?: string | null;
  strategy?: string | null;
  positionReviewedAt?: string | null;
  positionReviewedByUserId?: number | null;
  positionReviewedByName?: string | null;
  incomeTotal?: number;
  incomePaid?: number;
  incomeOutstanding?: number;
  incomeCount?: number;
  expenseTotal?: number;
  expensePaid?: number;
  expenseOutstanding?: number;
  expenseCount?: number;
  openTaskCount?: number;
  completedTaskCount?: number;
  overdueTaskCount?: number;
  taskProgressPercent?: number;
  taskSummaryVisibility?: 'full' | 'partial' | 'none';
  lastTaskAt?: string | null;
  lastMeaningfulActivityAt?: string | null;
  nextInactivityControlAt?: string | null;
  inactivityControlExclusionReason?: string | null;
  lastViewedAt?: string | null;
  lastViewedByUserId?: number | null;
  lastViewedByUserName?: string | null;
  lastViewedByResponsibleAt?: string | null;
  lastViewedByResponsibleUserId?: number | null;
  lastViewedByResponsibleUserName?: string | null;
  activityConfirmedAt?: string | null;
  activityConfirmedByUserId?: number | null;
  activityConfirmedByUserName?: string | null;
  inactivityRemindersEnabled?: boolean;
  inactivityRemindersDisabledReason?: string | null;
  isUnderControl?: boolean;
  controlMarkedAt?: string | null;
  controlMarkedByUserId?: number | null;
  controlMarkedByUserName?: string | null;
  isHiddenFromExecutor?: boolean;
  hiddenFromExecutorAt?: string | null;
  hiddenFromExecutorByUserId?: number | null;
  hiddenFromExecutorByUserName?: string | null;
  accessRequestedAt?: string | null;
  accessRequestedByUserId?: number | null;
  accessRequestedByUserName?: string | null;
  accessRequestReason?: string | null;
  canRevealSensitiveData?: boolean;
  courtInstanceKeys?: string[];
  hasStoredCourtInstanceBinding?: boolean;
  title: string;
  description?: string;
  status: string;
  createdAt: string;
  auditCreatedByUserId?: number | null;
  auditCreatedByUserName?: string | null;
  auditUpdatedAt?: string | null;
  auditUpdatedByUserId?: number | null;
  auditUpdatedByUserName?: string | null;
  auditIsDeleted?: boolean;
  auditDeletedAt?: string | null;
  auditDeletedByUserId?: number | null;
  auditDeletedByUserName?: string | null;
}

export interface CourtCasesRegistrySummary {
  total: number;
  active: number;
  upcoming: number;
  soon: number;
  withoutHearing: number;
  underControl: number;
  categories?: Array<{ name: string; count: number }>;
}

export interface CourtReportOverview {
  total: number;
  active: number;
  completed: number;
  amounts: CourtAmountSummary;
  recovery?: CourtRecoverySummary | null;
  byResponsible: CourtReportGroup[];
  byCourt: CourtReportGroup[];
  otherResponsibleCases: number;
  otherCourtCases: number;
}

export interface CourtRecoverySummary {
  markedReceivedTotal: number;
  remainingTotal: number;
}

export interface CourtAmountSummary {
  claimTotal: number;
  claimCases: number;
  awardedTotal: number;
  awardedCases: number;
  stateFeeTotal: number;
  stateFeeCases: number;
}

export interface CourtReportGroup {
  name: string;
  total: number;
  active: number;
  completed: number;
  decisionDurationSampleCount: number;
  averageDaysFromClaimToDecision: number | null;
  amounts: CourtAmountSummary;
  recovery?: CourtRecoverySummary | null;
}

export interface CourtWorkload {
  userId: number;
  userName: string;
  activeCases: number;
  hearingsNextSevenDays: number;
  overdueCourtTasks: number;
  canAssign: boolean;
}

export interface CourtTomorrowHearing {
  caseId: number;
  caseTitle: string;
  hearingAt: string;
  allDay: boolean;
  courtName: string;
  judgeName: string;
  courtroom: string;
  documentsPrepared: boolean;
  materialsReviewed: boolean;
  positionReviewed: boolean;
}

export interface ExpiringCaseAppeal {
  caseId: number;
  caseTitle: string;
  caseNumber: string;
  courtDecisionAt: string;
  appealDeadlineAt: string;
  decisionSummary: string;
}

export interface CaseAppealDecision {
  id: number;
  caseId: number;
  choice: 'appeal';
  taskId: number | null;
  decidedAt: string;
  decidedByUserName?: string;
}

export interface CaseAppealReminder {
  sent: boolean;
  recipientUserId: number;
}

export interface CaseCalendarEvent {
  id: string;
  kind: 'task' | 'case-deadline' | 'procedural-deadline' | 'court' | string;
  sourceType: string;
  sourceId?: number | null;
  title: string;
  startAt: string;
  endAt: string;
  allDay: boolean;
  clientCaseId: number;
  caseTitle: string;
  clientName?: string | null;
  legalEntityName?: string | null;
  responsibleUserId?: number | null;
  responsibleName: string;
  status: string;
  priority: string;
  deadlineType?: string | null;
  isOverdue: boolean;
  isWarning: boolean;
  courtName?: string | null;
  courtCaseNumber?: string | null;
  documentsPrepared?: boolean | null;
  materialsReviewed?: boolean | null;
  sourceCheckedAt?: string | null;
  previousScheduledAt?: string | null;
  previousAllDay?: boolean | null;
}

export interface CaseCalendarSummary {
  from: string;
  to: string;
  totalEventCount: number;
  overdueCount: number;
  warningCount: number;
  courtEventCount: number;
  proceduralDeadlineCount: number;
  caseDeadlineCount: number;
  taskCount: number;
  nearestEvent?: CaseCalendarEvent | null;
}

export interface ClientCaseProceduralDeadline {
  id: number;
  clientCaseId: number;
  deadlineType: string;
  deadlineTypeLabel: string;
  title: string;
  description?: string | null;
  dueAt: string;
  allDay: boolean;
  status: string;
  statusLabel: string;
  warningDaysBefore: number;
  taskJournalItemId?: number | null;
  clientCaseDocumentId?: number | null;
  sourceType: string;
  sourceId?: number | null;
  sourceUrl?: string | null;
  sourceCheckedAt?: string | null;
  sourceConfidence?: string | null;
  notes?: string | null;
  createdAt: string;
  createdByUserId?: number | null;
  createdByUserName?: string | null;
  updatedAt?: string | null;
  updatedByUserId?: number | null;
  updatedByUserName?: string | null;
  closedAt?: string | null;
  closedByUserId?: number | null;
  closedByUserName?: string | null;
  closeReason?: string | null;
  isOverdue: boolean;
  isWarning: boolean;
}

export interface UpsertClientCaseProceduralDeadlinePayload {
  deadlineType?: string;
  title?: string;
  description?: string;
  dueAt?: string;
  allDay?: boolean;
  status?: string;
  warningDaysBefore?: number;
  taskJournalItemId?: number | null;
  clientCaseDocumentId?: number | null;
  sourceType?: string;
  sourceId?: number | null;
  notes?: string;
  closeReason?: string;
}

export interface ProceduralDeadlineCalculationPayload {
  startAt?: string;
  rule?: 'calendarMonths' | 'calendarDays' | 'workingDays' | string;
  monthsToAdd?: number;
  daysToAdd?: number;
  rollForwardToWorkingDay?: boolean;
}

export interface ProceduralDeadlineCalculationResult {
  deadlineAt?: string | null;
  rule: string;
  monthsToAdd: number;
  daysToAdd: number;
  rollForwardToWorkingDay: boolean;
  startAt?: string | null;
  rawDeadlineAt?: string | null;
  skippedNonWorkingDays?: number;
  rollForwardDays?: number;
  explanation?: string;
  calendarOverrides?: ProceduralDeadlineCalendarSettings | null;
}

export interface ProceduralDeadlineCalendarDate {
  date: string;
  note?: string | null;
}

export interface ProceduralDeadlineCalendarSettings {
  workingDates: ProceduralDeadlineCalendarDate[];
  nonWorkingDates: ProceduralDeadlineCalendarDate[];
  updatedAt?: string | null;
}

export interface ClientCaseCourtEvent {
  id: number;
  clientCaseId: number;
  eventType: string;
  eventTypeLabel: string;
  title: string;
  description?: string | null;
  scheduledAt: string;
  allDay: boolean;
  previousScheduledAt?: string | null;
  previousAllDay?: boolean | null;
  courtInstance: string;
  courtInstanceLabel: string;
  courtId?: number | null;
  courtName?: string | null;
  courtCaseNumber?: string | null;
  courtroom?: string | null;
  judgeName?: string | null;
  secretaryName?: string | null;
  movementStatus: string;
  movementStatusLabel: string;
  resultSummary?: string | null;
  hearingOutcome?: 'postponed' | 'considered' | 'interim' | null;
  hearingOutcomeNote?: string | null;
  hearingOutcomeRecordedAt?: string | null;
  hearingOutcomeRecordedByUserId?: number | null;
  hearingOutcomeRecordedByUserName?: string | null;
  canRecordHearingOutcome: boolean;
  sourceType: string;
  sourceUrl?: string | null;
  sourceCheckedAt?: string | null;
  sourceConfidence?: string | null;
  clientCaseDocumentId?: number | null;
  proceduralDeadlineId?: number | null;
  createdAt: string;
  createdByUserId?: number | null;
  createdByUserName?: string | null;
  updatedAt?: string | null;
  updatedByUserId?: number | null;
  updatedByUserName?: string | null;
  isOverdue: boolean;
}

export interface ClientCaseHearingPreparation {
  hearingAt: string;
  contractCheckedAt: string | null;
  contractCheckedByName: string;
  authorityCheckedAt: string | null;
  authorityCheckedByName: string;
  materialsCheckedAt: string | null;
  materialsCheckedByName: string;
  documentIds: number[];
}

export interface ClientCaseCourtEventHistory {
  id: number;
  clientCaseCourtEventId: number;
  clientCaseId: number;
  action: string;
  summary: string;
  occurredAt: string;
  actorUserId?: number | null;
  actorUserName?: string | null;
}

export interface UpsertClientCaseCourtEventPayload {
  eventType?: string;
  title?: string;
  description?: string;
  scheduledAt?: string;
  allDay?: boolean;
  courtInstance?: string;
  courtId?: number | null;
  courtName?: string;
  courtCaseNumber?: string;
  courtroom?: string;
  judgeName?: string;
  secretaryName?: string;
  movementStatus?: string;
  resultSummary?: string;
  sourceType?: string;
  clientCaseDocumentId?: number | null;
  proceduralDeadlineId?: number | null;
}

export interface ClientCaseCourt {
  id: number;
  name: string;
  instance: string;
  instanceLabel: string;
  code?: string | null;
  url?: string | null;
  address?: string | null;
  contacts?: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  createdByUserId?: number | null;
  createdByUserName?: string | null;
  updatedAt?: string | null;
  updatedByUserId?: number | null;
  updatedByUserName?: string | null;
}

export interface UpsertClientCaseCourtPayload {
  name?: string;
  instance?: string;
  code?: string;
  url?: string;
  address?: string;
  contacts?: string;
  isActive?: boolean;
  sortOrder?: number;
}

export interface ClientCaseCourtInstance {
  id: number;
  clientCaseId: number;
  instance: string;
  instanceLabel: string;
  courtId?: number | null;
  courtName?: string | null;
  courtCaseNumber?: string | null;
  judicialUid?: string | null;
  courtUrl?: string | null;
  judgeName?: string | null;
  courtroom?: string | null;
  secretaryName?: string | null;
  notes?: string | null;
  createdAt: string;
  createdByUserId?: number | null;
  createdByUserName?: string | null;
  updatedAt?: string | null;
  updatedByUserId?: number | null;
  updatedByUserName?: string | null;
  complaints: ClientCaseCourtComplaint[];
}

export interface UpsertClientCaseCourtInstancePayload {
  expectedInstanceId?: number;
  expectedCourtUrl?: string;
  courtId?: number | null;
  courtName?: string;
  courtCaseNumber?: string;
  judicialUid?: string;
  courtUrl?: string;
  judgeName?: string;
  courtroom?: string;
  secretaryName?: string;
  notes?: string;
}

export interface ClientCaseCourtComplaint {
  id: number;
  clientCaseId: number;
  courtInstanceId: number;
  complaintType: string;
  complaintTypeLabel: string;
  title: string;
  targetInstance: string;
  targetInstanceLabel: string;
  filedAt?: string | null;
  filedBy: 'ours' | 'opponent' | 'unknown';
  status: string;
  statusLabel: string;
  clientCaseDocumentId?: number | null;
  notes?: string | null;
  isArchived: boolean;
  createdAt: string;
  createdByUserId?: number | null;
  createdByUserName?: string | null;
  updatedAt?: string | null;
  updatedByUserId?: number | null;
  updatedByUserName?: string | null;
}

export interface UpsertClientCaseCourtComplaintPayload {
  complaintType?: string;
  title?: string;
  targetInstance?: string;
  filedAt?: string | null;
  filedBy?: 'ours' | 'opponent' | 'unknown';
  status?: string;
  clientCaseDocumentId?: number | null;
  notes?: string;
}

export interface ClientCaseCourtParty {
  id: number;
  clientCaseId: number;
  relatedPartyId?: number | null;
  displayName: string;
  side: string;
  sideLabel: string;
  processRole: string;
  representativeName?: string | null;
  notes?: string | null;
  sourceType?: string | null;
  sourceUrl?: string | null;
  sourceCheckedAt?: string | null;
  sourceConfidence?: string | null;
  isArchived: boolean;
  createdAt: string;
  createdByUserId?: number | null;
  createdByUserName?: string | null;
  updatedAt?: string | null;
  updatedByUserId?: number | null;
  updatedByUserName?: string | null;
}

export interface UpsertClientCaseCourtPartyPayload {
  relatedPartyId?: number | null;
  displayName?: string;
  side?: string;
  processRole?: string;
  representativeName?: string;
  notes?: string;
}

export interface ClientCaseActivity {
  lastViewedAt?: string | null;
  lastViewedByUserId?: number | null;
  lastViewedByUserName?: string | null;
  lastViewedByResponsibleAt?: string | null;
  lastViewedByResponsibleUserId?: number | null;
  lastViewedByResponsibleUserName?: string | null;
  activityConfirmedAt?: string | null;
  activityConfirmedByUserId?: number | null;
  activityConfirmedByUserName?: string | null;
  inactivityRemindersEnabled: boolean;
  inactivityRemindersDisabledReason?: string | null;
  lastMeaningfulActivityAt?: string | null;
  nextInactivityControlAt?: string | null;
  inactivityControlExclusionReason?: string | null;
  eventHistory?: string | null;
}

export interface ClientCaseTimelineEntry {
  id: number;
  clientCaseId: number;
  occurredAt?: string | null;
  text: string;
}

export interface ClientCaseConversationEntry {
  id: number;
  clientCaseId: number;
  occurredAt?: string | null;
  text: string;
  authorName?: string | null;
  kind: 'message' | 'comment' | string;
  attachments?: ClientCaseConversationAttachment[];
}

export interface ClientCaseConversationAttachment {
  documentId: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedByName?: string | null;
  uploadedAt?: string | null;
}

export interface CaseTaskConversationPage {
  items: CaseTaskConversationMessage[];
  nextBeforeId?: number | null;
}

export interface CaseConversationFeedPage {
  items: {
    id: number;
    occurredAt?: string | null;
    caseMessage?: ClientCaseConversationEntry | null;
    taskMessage?: CaseTaskConversationMessage | null;
  }[];
  nextBefore?: string | null;
}

export interface CaseTaskConversationMessage {
  id: number;
  taskId: number;
  taskTitle: string;
  createdAt: string;
  authorName?: string | null;
  text: string;
  mentions?: { userId: number; name: string }[];
  linkParticipantIds?: number[];
  attachments: { id: number; fileName: string; contentType: string; size: number }[];
}

export interface ClientCaseSummary {
  id: number;
  taskSummaryVisibility?: 'full' | 'partial' | 'none';
  hasCompletePaymentVisibility?: boolean | null;
  title: string;
  caseNumber: string;
  status: string;
  statusLabel: string;
  priority: string;
  priorityLabel: string;
  stage: string;
  ownerName: string;
  responsibleUserId?: number | null;
  responsibleName: string;
  startDate?: string | null;
  dueDate?: string | null;
  nextHearingAt?: string | null;
  openTaskCount: number;
  overdueTaskCount: number;
  completedTaskCount: number;
  taskProgressPercent: number;
  feeAmount?: number | null;
  paidAmount: number;
  debtAmount: number;
  lastTaskAt?: string | null;
  lastViewedAt?: string | null;
  lastViewedByResponsibleAt?: string | null;
  lastViewedByResponsibleUserId?: number | null;
  lastViewedByResponsibleUserName?: string | null;
}

export interface ClientCaseAccessRequest {
  clientCaseId: number;
  caseNumber: string;
  title: string;
  ownerName: string;
  responsibleUserId?: number | null;
  responsibleName: string;
  requestedAt: string;
  requestedByUserId?: number | null;
  requestedByUserName: string;
  reason: string;
  isHiddenFromExecutor: boolean;
}

export interface ClientCaseAccessRequestResolution {
  clientCaseId: number;
  granted: boolean;
  resolvedAt: string;
  resolvedByUserName: string;
  isHiddenFromExecutor: boolean;
}

export type CaseFinanceRegistryKind = 'invoice' | 'payment' | 'accrual' | 'contract' | 'act' | 'operation' | 'powerOfAttorney';

export interface CaseFinanceRegistryQuery {
  page: number;
  pageSize: number;
  search?: string;
  from?: string;
  to?: string;
  /** Zero selects documents without a confirmed seller. Omit for all visible companies. */
  companyId?: number;
  kind?: CaseFinanceRegistryKind;
  sort?: 'dateDesc' | 'dateAsc' | 'amountDesc' | 'amountAsc';
  differenceCompanyId?: number;
  differenceDirection?: 'Income' | 'Expense';
  differencePage?: number;
  differencePageSize?: number;
}

export interface CaseFinanceRegistryCompany {
  companyId: number;
  companyName: string;
}

export interface CaseFinanceReconciliation {
  accrued: number;
  paid: number;
  outstanding: number;
  actual: number;
  difference: number;
  discrepancyCount?: number;
}

export interface CaseFinanceCompanyTotals extends CaseFinanceRegistryCompany {
  income: CaseFinanceReconciliation;
  expense: CaseFinanceReconciliation;
}

export interface CaseFinanceRegistryRow extends CaseFinanceRegistryCompany {
  key: string;
  kind: CaseFinanceRegistryKind;
  documentId: number | null;
  date: string | null;
  number: string | null;
  title: string;
  status: string | null;
  direction: 'Income' | 'Expense' | null;
  amount: number | null;
  currency: string;
  paid: number | null;
  outstanding: number | null;
}

export interface CaseFinanceDiscrepancy extends CaseFinanceRegistryCompany {
  key: string;
  direction: 'Income' | 'Expense';
  label: string;
  paid: number;
  actual: number;
  difference: number;
  items: CaseFinanceRegistryRow[];
}

export interface CaseFinanceDiscrepancyPage {
  companyId: number;
  direction: 'Income' | 'Expense';
  page: number;
  pageSize: number;
  total: number;
  items: CaseFinanceDiscrepancy[];
}

export interface CaseFinanceRegistryPage {
  caseId: number;
  page: number;
  pageSize: number;
  total: number;
  limited: boolean;
  canExport?: boolean;
  discrepancies?: CaseFinanceDiscrepancyPage;
  companies: CaseFinanceRegistryCompany[];
  totals: CaseFinanceCompanyTotals[];
  items: CaseFinanceRegistryRow[];
}

export interface CaseFinanceFilters {
  dateFrom?: string;
  dateTo?: string;
  dateField?: 'document' | 'planned' | 'paid';
  search?: string;
  section?: 'payments' | 'invoices' | 'contracts' | 'acts' | 'powers' | 'operations';
  order?: 'asc' | 'desc';
}

export interface ClientCaseFinanceDetail {
  caseId: number;
  hasCompletePaymentVisibility?: boolean;
  canExportPayments?: boolean;
  canExport?: boolean;
  filters?: CaseFinanceFilters | null;
  caseTitle: string;
  ownerName: string;
  totals: ClientCaseFinanceTotals;
  calendar?: ClientCaseFinanceCalendar | null;
  invoices: ClientCaseFinanceInvoice[];
  payments: ClientCaseFinancePayment[];
  contracts: ClientCaseFinanceContract[];
  operations?: {
    id: number;
    direction: string;
    date: string;
    amount: number;
    currency: string;
    category?: string | null;
    number?: string | null;
    counterpartyName?: string | null;
    description?: string | null;
  }[];
  acts?: { id: number; number: string; date: string; title?: string | null; amount: number; status: string }[];
  powers?: { id: number; fileName: string; date: string; status: string }[];
}

export interface CourtRecoveryPayment {
  paymentId: number;
  date: string;
  description: string;
  paidAmount: number;
  allocatedAmount: number | null;
  effectiveAmount: number;
  warning: string | null;
}

export interface CourtRecoveryOverview {
  awardedAmount: number | null;
  receivedAmount: number | null;
  remainingAmount: number | null;
  linkedPayments: CourtRecoveryPayment[];
  availablePayments: CourtRecoveryPayment[];
  hasMoreAvailablePayments: boolean;
  hasCompletePaymentVisibility: boolean;
}

export interface ClientCaseFinanceTotals {
  incomePlanned?: number;
  incomeOverdue?: number;
  expensePlanned?: number;
  expenseOverdue?: number;
  feeAmount: number;
  incomeTotal: number;
  incomePaid: number;
  incomeOutstanding: number;
  incomeCount: number;
  expenseTotal: number;
  expensePaid: number;
  expenseOutstanding: number;
  expenseCount: number;
  plannedMargin: number;
  paidMargin: number;
  outstandingBalance: number;
}

export interface ClientCaseFinanceCalendar {
  paymentCount: number;
  planTotal: number;
  paidTotal: number;
  outstandingTotal: number;
  overdueTotal: number;
  paidCount: number;
  plannedCount: number;
  overdueCount: number;
  cancelledCount: number;
  nextPaymentDate?: string | null;
}

export interface ClientCaseFinanceInvoice {
  canOpen?: boolean;
  counterpartyName?: string | null;
  id: number;
  number: string;
  date?: string | null;
  amount: number;
  paidAmount: number;
  outstandingAmount: number;
  status: PaymentStatus | string;
  workflowStatus: InvoiceWorkflowStatus | string;
  contractId?: number | null;
  contractNumber?: string | null;
}

export interface ClientCaseFinancePayment {
  counterpartyName?: string | null;
  id: number;
  documentKind: DocumentKind | string;
  type: PaymentKind | string;
  amount: number;
  paidAmount: number;
  outstandingAmount: number;
  status: PaymentStatus | string;
  date: string;
  plannedDate: string;
  paidDate?: string | null;
  invoiceId?: number | null;
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  contractId?: number | null;
  contractNumber?: string | null;
  paymentSourceName?: string | null;
  paymentOrderNumber?: string | null;
  paymentDocumentDate?: string | null;
  description?: string | null;
}

export interface ClientCaseFinanceContract {
  id: number;
  number: string;
  title?: string | null;
  date: string;
  amount?: number | null;
  status: ContractStatus | string;
}

export interface ClientCaseWorkOrder {
  id?: number | null;
  clientCaseId: number;
  title: string;
  status: string;
  statusLabel: string;
  currency: string;
  notes?: string | null;
  totalAmount: number;
  createdAt?: string | null;
  createdByUserId?: number | null;
  createdByUserName?: string | null;
  updatedAt?: string | null;
  updatedByUserId?: number | null;
  updatedByUserName?: string | null;
  approvalRequestedAt?: string | null;
  approvalRequestedByUserId?: number | null;
  approvalRequestedByUserName?: string | null;
  approvalDecisionAt?: string | null;
  approvalDecisionByUserId?: number | null;
  approvalDecisionByUserName?: string | null;
  approvalComment?: string | null;
  items: ClientCaseWorkOrderItem[];
}

export interface ClientCaseWorkOrderInvoice {
  paymentId: number;
  invoiceEntityId?: number | null;
  number: string;
  date: string;
  dueDate: string;
  amount: number;
  documentId?: number | null;
  workOrder: ClientCaseWorkOrder;
}

export interface ClientCaseWorkOrderAct {
  actId: number;
  number: string;
  date: string;
  amount: number;
  documentId?: number | null;
  lineItemCount: number;
  workOrder: ClientCaseWorkOrder;
}

export interface ClientCaseWorkOrderContract {
  contractId: number;
  number: string;
  date: string;
  startDate: string;
  amount?: number | null;
  documentId?: number | null;
  clientId?: number | null;
  legalEntityId?: number | null;
  workOrder: ClientCaseWorkOrder;
}

export interface ClientCaseWorkOrderItem {
  id: number;
  clientCaseWorkOrderId: number;
  serviceName: string;
  description?: string | null;
  executorUserId?: number | null;
  executorName?: string | null;
  dueDate?: string | null;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
  sortOrder: number;
}

export interface ExternalWorkOrderApprovalStatus {
  publicId: string;
  version: number;
  status: string;
  recipientName: string;
  recipientEmail: string;
  recipientType: 'client' | 'representative' | string;
  createdAt: string;
  expiresAt: string;
  openedAt?: string | null;
  lastSentAt?: string | null;
  decision?: string | null;
  decisionComment?: string | null;
  decisionAt?: string | null;
}

export interface ExternalWorkOrderApprovalInput {
  recipientName: string;
  recipientEmail: string;
  recipientType: 'client' | 'representative';
  documentIds?: number[];
  deliveryChannel?: 'email' | 'email_and_max';
}

export interface ExternalWorkOrderApprovalPreview {
  recipientName: string;
  recipientEmail: string;
  recipientType: string;
  snapshot: ExternalWorkOrderSnapshot;
  previewKey: string;
}

export interface ExternalWorkOrderApprovalHistory {
  items: ExternalWorkOrderApprovalStatus[];
  nextBeforeVersion: number | null;
}

export interface ExternalWorkOrderSnapshotItem {
  serviceName: string;
  description?: string | null;
  dueDate?: string | null;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
}

export interface ExternalWorkOrderSnapshot {
  organizationName: string;
  clientName: string;
  caseTitle: string;
  caseNumber: string;
  version: number;
  title: string;
  currency: string;
  totalAmount: number;
  items: ExternalWorkOrderSnapshotItem[];
  attachments?: ExternalWorkOrderSnapshotAttachment[];
}

export interface ExternalWorkOrderSnapshotAttachment {
  publicId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
}

export interface PublicWorkOrderApproval {
  publicId: string;
  status: string;
  expiresAt: string;
  recipientHint: string;
  snapshot: ExternalWorkOrderSnapshot;
  decision?: string | null;
  decisionComment?: string | null;
  decisionAt?: string | null;
}

export type WorkOrderApprovalDecision = 'approved' | 'revision_requested' | 'rejected';

export interface PublicWorkOrderApprovalDecision {
  publicId: string;
  version: number;
  status: string;
  decision: string;
  comment?: string | null;
  decisionAt?: string | null;
}

export interface ClientCaseCourtSyncRun {
  higherCourtInstance?: string | null;
  clientCaseId: number;
  status: 'manual-check-recorded' | 'binding-required' | 'external-sync-completed' | 'external-sync-error' | string;
  hasCourtBinding: boolean;
  message: string;
  checkedAt: string;
  checkedByUserId?: number | null;
  checkedByUserName?: string | null;
  courtName?: string | null;
  courtCaseNumber?: string | null;
  judicialUid?: string | null;
  courtUrl?: string | null;
  syncedFromExternalSource?: boolean;
  updatedFields?: string[];
  createdCourtEvents?: number;
  updatedCourtEvents?: number;
  createdCourtParties?: number;
  createdCourtActDocuments?: number;
  pendingCourtActDocuments?: number;
  createdProceduralDeadlines?: number;
  newItems?: string[];
  changedItems?: string[];
  removedItems?: string[];
  conflictItems?: string[];
  nextHearingAt?: string | null;
}

export interface ClientCaseCourtSyncRunRequest {
  instance?: string;
  manualOnly?: boolean;
  comment?: string;
}

export interface ClientCaseCourtSyncSearchRequest {
  sourceUrl?: string | null;
  courtCaseNumber?: string | null;
  judicialUid?: string | null;
  courtName?: string | null;
  partyName?: string | null;
  instance?: string | null;
}

export interface ClientCaseCourtSyncSearchResult {
  alreadyLinked?: boolean;
  relatedSourceUrl?: string | null;
  higherCourtMessage?: string | null;
  providerKey: string;
  sourceType: string;
  sourceUrl: string;
  courtName: string;
  courtCaseNumber: string;
  judicialUid: string;
  instance: string;
  instanceLabel: string;
  title: string;
  summary: string;
  previewMilestones?: { date: string; title: string }[];
  canFetch: boolean;
  requiresInstanceConfirmation?: boolean;
  requiresReview: boolean;
  differences: ClientCaseCourtSyncDifference[];
}

export interface ClientCaseCourtSyncDifference {
  field: string;
  label: string;
  currentValue: string;
  sourceValue: string;
  kind: 'fill' | 'replace';
}

export interface ClientCaseCourtSyncBindRequest {
  relatedSourceUrl?: string;
  expectedRelatedInstanceId?: number;
  relatedDraft?: { courtroom: string; secretaryName: string; notes: string };
  instance?: string | null;
  providerKey?: string | null;
  sourceType?: string | null;
  sourceUrl?: string | null;
  courtName?: string | null;
  courtCaseNumber?: string | null;
  judicialUid?: string | null;
  judgeName?: string | null;
  confirmDifferences?: boolean;
  confirmedInstance?: string;
}

export interface ClientCaseCourtSyncBinding {
  clientCaseId: number;
  instance: string;
  providerKey: string;
  sourceType: string;
  courtName: string;
  courtCaseNumber: string;
  courtUrl: string;
  judicialUid: string;
  message: string;
  syncedFromExternalSource?: boolean;
  updatedFields?: string[];
  createdCourtEvents?: number;
  updatedCourtEvents?: number;
  newItems?: string[];
  changedItems?: string[];
  removedItems?: string[];
  conflictItems?: string[];
  createdCourtParties?: number;
  createdCourtActDocuments?: number;
  pendingCourtActDocuments?: number;
  createdProceduralDeadlines?: number;
  syncError?: string;
  courtInstance: ClientCaseCourtInstance;
}

export interface ClientCaseCourtSyncLog {
  id: number;
  clientCaseId: number;
  status: 'manual-check-recorded' | 'binding-required' | 'external-sync-completed' | 'external-sync-error' | 'history' | string;
  message: string;
  occurredAt?: string | null;
  actorName?: string | null;
}

export interface CourtSyncHealthCase {
  caseId: number;
  title: string;
  caseNumber: string;
  providerName: string;
  courtUrl: string;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  failureStartedAt: string | null;
  lastError: string;
  monitoringEnabled: boolean;
}

export interface CourtSyncHealthPage {
  items: CourtSyncHealthCase[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ClientCaseCourtSyncJournalEntry {
  id: string;
  logId: number;
  clientCaseId: number;
  clientCaseTitle: string;
  caseNumber?: string | null;
  ownerName?: string | null;
  courtName?: string | null;
  courtCaseNumber?: string | null;
  courtUrl?: string | null;
  providerKey: string;
  providerLabel: string;
  status: ClientCaseCourtSyncLog['status'];
  hasError: boolean;
  message: string;
  occurredAt?: string | null;
  ageDays?: number | null;
  actorName?: string | null;
}

export interface ClientCaseCourtSyncSettings {
  isEnabled: boolean;
  featureFlagEnabled: boolean;
  intervalMinutes: number;
  batchSize: number;
  minIntervalMinutes: number;
  maxIntervalMinutes: number;
  minBatchSize: number;
  maxBatchSize: number;
}

export interface ClientCaseCourtSyncProvider {
  key: string;
  label: string;
  sourceType: string;
  schemaVersion: number;
  capabilities: Array<
    | 'case-search'
    | 'case-binding'
    | 'case-reading'
    | 'document-download'
    | 'change-detection'
    | 'manual-sync'
    | 'background-sync'
    | string
  >;
  status: 'active' | 'manual-only' | 'planned' | string;
  isAvailable: boolean;
  featureFlagEnabled: boolean;
  supportsManualRun: boolean;
  supportsBackgroundSync: boolean;
  supportedHosts: string[];
  message: string;
}

export type ClientCaseRelatedPartySourceType = 'client' | 'externalContact' | 'legalEntity';

export interface ClientCaseRelatedParty {
  id: number;
  clientCaseId: number;
  sourceType: ClientCaseRelatedPartySourceType;
  sourceId?: number | null;
  clientId?: number | null;
  externalContactId?: number | null;
  legalEntityId?: number | null;
  displayName: string;
  role?: string | null;
  organizationName?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  createdAt: string;
  createdByUserId?: number | null;
  createdByUserName?: string | null;
  isArchived?: boolean;
  archivedAt?: string | null;
  archivedByUserId?: number | null;
  archivedByUserName?: string | null;
  archiveReason?: string | null;
}

export interface ClientCaseDocument {
  id: number;
  clientCaseId: number;
  documentKey: string;
  versionGroupId?: number | null;
  templateKey?: string | null;
  templateLabel?: string | null;
  sourceTaskId?: number | null;
  sourceEventId?: number | null;
  sourceWorkOrderId?: number | null;
  sourceInvoiceId?: number | null;
  sourceStage?: string | null;
  version: number;
  documentType: string;
  status: string;
  originalFileName: string;
  contentType: string;
  sizeBytes: number;
  sourceType?: string | null;
  sourceUrl?: string | null;
  sourceCheckedAt?: string | null;
  sourceConfidence?: string | null;
  uploadedByUserId?: number | null;
  uploadedByName: string;
  uploadedAt: string;
  isLatestVersion: boolean;
}

export interface ClientCaseDocumentTemplate {
  key: string;
  label: string;
  documentType: string;
  heading: string;
  caseTypes?: string[];
  description?: string | null;
  content?: string | null;
  version?: number;
  isActive?: boolean;
  updatedAt?: string | null;
}

export interface ClientCaseDocumentTemplateToken {
  key: string;
  category: string;
  description: string;
  placeholder: string;
}

export interface RenderedCaseDocumentTemplate {
  templateKey: string;
  templateLabel: string;
  documentType: string;
  fileName: string;
  html: string;
}

export interface InvoiceClientCaseLink {
  id: number;
  clientId?: number | null;
  legalEntityId?: number | null;
  legalEntityName?: string | null;
  title: string;
  status: string;
  createdAt: string;
}

export interface DealType {
  id: number;
  name: string;
  description: string;
  colorHex: string;
  isActive: boolean;
  createdAt: string;
}

export type PaymentKind = 'Income' | 'Expense';

export type MoneyOperationDirection = 'Income' | 'Expense' | 'Transfer';
export type MoneyOperationSource = 'Bank' | 'Cash' | 'Card' | 'EMoney';
export type MoneyOperationAccountingType = 'Fact' | 'Plan';
export type MoneyOperationMatchStatus = 'None' | 'ClarificationRequired' | 'Matched' | 'Ignored';
export type MoneyOperationJournalStatus = 'Posted' | 'Processing' | 'Error';
export type CashOrderStatus = 'Draft' | 'Posted' | 'Cancelled';
export type CashOrderType = 'Incoming' | 'Outgoing';

export interface MoneyAccount {
  id: number;
  companyId?: number | null;
  companyName?: string | null;
  canUseForNewOperations?: boolean;
  canEditExistingOperations?: boolean;
  bankConnectionAccountId?: number | null;
  name: string;
  source: MoneyOperationSource;
  currency: string;
  bankName?: string | null;
  bankAccountNumber?: string | null;
  bankBik?: string | null;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt?: string | null;
}

export interface MoneyOperation {
  id: number;
  source: MoneyOperationSource;
  direction: MoneyOperationDirection;
  accountingType: MoneyOperationAccountingType;
  journalStatus?: MoneyOperationJournalStatus;
  moneyAccountId?: number | null;
  moneyAccountName?: string | null;
  moneyAccount?: MoneyAccount | null;
  accountName?: string | null;
  counterpartyName?: string | null;
  responsibleUserId?: number | null;
  responsibleName?: string | null;
  incomeTypeId?: number | null;
  categoryName?: string | null;
  amount: number;
  vatRate?: number | null;
  vatAmount?: number | null;
  currency?: string | null;
  paymentOrderNumber?: string | null;
  date: string;
  recognitionDate?: string | null;
  isAdvancePayment: boolean;
  purpose?: string | null;
  paidInvoiceNumber?: string | null;
  paidAmount?: number | null;
  projectName?: string | null;
  directionName?: string | null;
  salesPointName?: string | null;
  paymentPriority?: number | null;
  paidAccountName?: string | null;
  linkedInvoiceId?: number | null;
  linkedInvoiceNumber?: string | null;
  linkedInvoiceDate?: string | null;
  isInvoiceLinkProtected?: boolean;
  readonly isBankImportProtected?: boolean;
  isLateInvoiceReceipt?: boolean;
  hasLateReceiptInvoice?: boolean;
  lateReceiptRefundRequested?: boolean;
  lateReceiptRefundConfirmed?: boolean;
  lateReceiptBalanceCredited?: boolean;
  isLateReceiptRefundDebit?: boolean;
  lateReceiptRefundReference?: string | null;
  linkedContractId?: number | null;
  linkedContractNumber?: string | null;
  linkedActId?: number | null;
  linkedActNumber?: string | null;
  linkedActDate?: string | null;
  matchStatus?: MoneyOperationMatchStatus;
  matchedAt?: string | null;
  matchComment?: string | null;
  attachmentCount?: number;
  attachmentSummary?: string | null;
  createdAt: string;
  updatedAt?: string | null;
  isReadonly?: boolean;
  relatedPaymentId?: number | null;
  cashOrderId?: number | null;
  cashOrderNumber?: string | null;
  cashOrderDate?: string | null;
  cashOrderStatus?: CashOrderStatus | null;
  canCreateCashOrder?: boolean;
  transferTargetMoneyAccountId?: number | null;
}

export interface MoneyOperationTransferRequest {
  sourceMoneyAccountId: number;
  targetMoneyAccountId: number;
  amount: number;
  currency?: string | null;
  date: string;
  recognitionDate?: string | null;
  paymentOrderNumber?: string | null;
  purpose?: string | null;
  responsibleUserId?: number | null;
}

export interface MoneyOperationTransferResponse {
  sourceOperation: MoneyOperation;
  targetOperation: MoneyOperation;
}

export interface CashOrder {
  id: number;
  number: string;
  type: CashOrderType;
  status: CashOrderStatus;
  date: string;
  amount: number;
  currency?: string | null;
  clientId?: number | null;
  clientName?: string | null;
  paymentId?: number | null;
  moneyOperationId?: number | null;
  invoiceId?: number | null;
  originType?: 'payment' | 'moneyOperation' | 'inventory' | 'manual' | string;
  account?: string | null;
  selectedMoneyAccountId?: number | null;
  hasLinkedCashAccount?: boolean;
  payerName?: string | null;
  receiverName?: string | null;
  basis?: string | null;
  appendix?: string | null;
  comment?: string | null;
  cancelledAt?: string | null;
  cancelledReason?: string | null;
  createdAt: string;
  createdByUserId?: number | null;
  createdByUserName?: string | null;
  updatedAt?: string | null;
  updatedByUserId?: number | null;
  updatedByUserName?: string | null;
}

export interface NextCashOrderNumber {
  number: string;
  type: CashOrderType;
  date: string;
}

export interface CashBookDay {
  date: string;
  openingBalance: number;
  income: number;
  expense: number;
  closingBalance: number;
  incomingCount: number;
  outgoingCount: number;
}

export interface CashBookSummary {
  from: string;
  to: string;
  accountName?: string | null;
  moneyAccountId?: number | null;
  currencyStatus?: 'single' | 'empty' | 'mixed' | 'unknown';
  currency?: string | null;
  openingBalance: number;
  income: number;
  expense: number;
  closingBalance: number;
  incomingCount: number;
  outgoingCount: number;
  days: CashBookDay[];
  vatSummary?: {
    rates: Array<{
      rate: number;
      incomeVat: number;
      expenseVat: number;
      incomingCount: number;
      outgoingCount: number;
    }>;
    withoutRateCount: number;
    unconfirmedCount: number;
  } | null;
}

export interface CashOrderRegister {
  items: CashOrder[];
  total: number;
  page: number;
  pageSize: number;
  moneyAccountId?: number | null;
  incomingCount: number;
  outgoingCount: number;
  draftCount: number;
  postedCount: number;
  cancelledCount: number;
  amountsAvailable?: boolean;
  currencyStatus?: 'single' | 'empty' | 'mixed' | 'unknown';
  currency?: string | null;
  incomingAmount: number | null;
  outgoingAmount: number | null;
}

export interface CashInventory {
  id: number;
  number: string;
  date: string;
  accountName: string;
  accountingBalance: number;
  actualBalance: number;
  difference: number;
  correctionCashOrderId?: number | null;
  correctionCashOrderNumber?: string | null;
  comment?: string | null;
  createdAt: string;
  updatedAt?: string | null;
}

export interface CashInventoryCreateRequest {
  date: string;
  accountName?: string | null;
  moneyAccountId?: number | null;
  actualBalance: number;
  comment?: string | null;
  createCorrection: boolean;
}

export interface MoneyOperationSourceSummary {
  source: MoneyOperationSource;
  startBalance: number | null;
  income: number | null;
  expense: number | null;
  endBalance: number | null;
}

export interface MoneyOperationAccountSummary {
  accountName: string;
  source: MoneyOperationSource;
  moneyAccountId?: number | null;
  companyId?: number | null;
  currencyStatus?: 'single' | 'unknown' | 'unattributed';
  currency?: string | null;
  startBalance: number | null;
  income: number | null;
  expense: number | null;
  endBalance: number | null;
  incomeCount: number;
  expenseCount: number;
}

export interface MoneyOperationDailyBalance {
  companyId?: number | null;
  moneyAccountId?: number | null;
  currency?: string | null;
  balanceKey?: string | null;
  date: string;
  accountName: string;
  source: MoneyOperationSource;
  openingBalance: number;
  income: number;
  expense: number;
  closingBalance: number;
  incomeCount: number;
  expenseCount: number;
  isBalanced: boolean;
}

export interface MoneyBalanceReconciliationResult {
  companyId?: number | null;
  moneyAccountId?: number | null;
  currency?: string | null;
  balanceKey?: string | null;
  id: number;
  date: string;
  accountName: string;
  source: MoneyOperationSource;
  openingBalance: number;
  income: number;
  expense: number;
  closingBalance: number;
  incomeCount: number;
  expenseCount: number;
  isBalanced: boolean;
  issueCount: number;
  checkedAt: string;
  checkedByUserId?: number | null;
}

export interface MoneyBalanceReconciliationRunResult {
  checkedAt: string;
  created: number;
  updated: number;
  issueCount: number;
  items: MoneyBalanceReconciliationResult[];
}

export interface MoneyOperationInvoiceCandidate {
  invoiceId: number;
  paymentId: number;
  invoiceNumber: string;
  invoiceDate?: string | null;
  amount: number;
  paidAmount: number;
  overpaymentHandling?: PaymentOverpaymentHandling | null;
  overpaymentComment?: string | null;
  outstandingAmount: number;
  status: PaymentStatus;
  clientId?: number | null;
  clientName?: string | null;
  counterpartyName?: string | null;
  matchReason?: string | null;
  score: number;
}

export interface MoneyOperationInvoiceCandidatePage {
  items: MoneyOperationInvoiceCandidate[];
  hasMore: boolean;
  search: string | null;
  cursor: string | null;
  nextCursor: string | null;
}

export interface MoneyOperationsSummary {
  startBalance: number | null;
  income: number | null;
  expense: number | null;
  endBalance: number | null;
  currencyStatus?: 'single' | 'empty' | 'mixed' | 'unknown';
  currency?: string | null;
  incomeCount: number;
  expenseCount: number;
  bySource: MoneyOperationSourceSummary[];
}

export interface CashFlowSourceBreakdown {
  source: MoneyOperationSource;
  openingBalance: number;
  income: number;
  expense: number;
  netCashFlow: number;
  closingBalance: number;
  incomeCount: number;
  expenseCount: number;
}

export interface CashFlowAccountBreakdown extends CashFlowSourceBreakdown {
  accountName: string;
}

export interface CashFlowDay {
  date: string;
  openingBalance: number;
  income: number;
  expense: number;
  netCashFlow: number;
  closingBalance: number;
  incomeCount: number;
  expenseCount: number;
}

export interface CashFlowReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  accountName?: string | null;
  openingBalance: number;
  income: number;
  expense: number;
  netCashFlow: number;
  closingBalance: number;
  incomeCount: number;
  expenseCount: number;
  bySource: CashFlowSourceBreakdown[];
  byAccount: CashFlowAccountBreakdown[];
  days: CashFlowDay[];
}

export interface CashFlowForecastDay {
  date: string;
  expectedIncome: number;
  expectedExpense: number;
  netProjectedFlow: number;
  projectedClosingBalance: number;
  incomeCount: number;
  expenseCount: number;
}

export interface CashFlowForecastReport {
  from: string;
  to: string;
  accountName?: string | null;
  openingBalance: number;
  expectedIncome: number;
  expectedExpense: number;
  netProjectedFlow: number;
  projectedClosingBalance: number;
  incomeCount: number;
  expenseCount: number;
  days: CashFlowForecastDay[];
}

export interface MoneyCategoryReportItem {
  categoryName: string;
  amount: number;
  count: number;
  share: number;
}

export interface MoneyCategoryReport {
  from: string;
  to: string;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  income: MoneyCategoryReportItem[];
  expense: MoneyCategoryReportItem[];
}

export interface CounterpartyReportItem {
  counterpartyName: string;
  income: number;
  expense: number;
  netTotal: number;
  totalAmount: number;
  incomeCount: number;
  expenseCount: number;
  share: number;
}

export interface CounterpartyReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  counterparties: CounterpartyReportItem[];
}

export interface ProjectReportItem {
  projectName: string;
  income: number;
  expense: number;
  netTotal: number;
  totalAmount: number;
  incomeCount: number;
  expenseCount: number;
  share: number;
}

export interface ProjectReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  projects: ProjectReportItem[];
}

export interface LegalWorkCaseStatusItem {
  status: string;
  statusLabel: string;
  count: number;
  feeTotal: number;
  overdueDeadlines: number;
}

export interface LegalWorkCaseTypeItem {
  caseType: string;
  count: number;
  feeTotal: number;
  activeTasks: number;
}

export interface LegalWorkResponsibleItem {
  responsibleUserId?: number | null;
  responsibleName: string;
  activeCases: number;
  closedCases: number;
  lostCases: number;
  openTasks: number;
  overdueTasks: number;
  onApprovalTasks: number;
  overdueDeadlines: number;
  feeTotal: number;
  paidTotal: number;
  outstandingTotal: number;
}

export interface LegalWorkFinanceItem {
  status: string;
  statusLabel: string;
  caseCount: number;
  feeTotal: number;
  paidTotal: number;
  outstandingTotal: number;
}

export interface LegalWorkDeadlineSummaryItem {
  deadlineType: string;
  deadlineLabel: string;
  totalCount: number;
  overdueCount: number;
  upcomingCount: number;
}

export interface LegalWorkCaseItem {
  caseId: number;
  caseNumber: string;
  caseTitle: string;
  caseType: string;
  clientName: string;
  status: string;
  statusLabel: string;
  responsibleUserId?: number | null;
  responsibleName: string;
  createdAt: string;
  startDate?: string | null;
  dueDate?: string | null;
  feeAmount: number;
  paidTotal: number;
  outstandingTotal: number;
  openTasks: number;
  overdueTasks: number;
  onApprovalTasks: number;
  overdueDeadlines: number;
  upcomingDeadlines: number;
}

export interface LegalWorkDeadlineItem {
  caseId: number;
  caseNumber: string;
  caseTitle: string;
  clientName: string;
  responsibleUserId?: number | null;
  responsibleName: string;
  deadlineType: string;
  deadlineLabel: string;
  dueAt: string;
  daysOffset: number;
}

export interface LegalWorkReport {
  from: string;
  to: string;
  statusFilter: string;
  responsibleUserIdFilter?: number | null;
  caseTypeFilter: string;
  hasCompletePaymentVisibility: boolean;
  totalCases: number;
  activeCases: number;
  closedCases: number;
  lostCases: number;
  onHoldCases: number;
  overdueDeadlineCount: number;
  upcomingDeadlineCount: number;
  openTaskCount: number;
  overdueTaskCount: number;
  onApprovalTaskCount: number;
  feeTotal: number;
  paidTotal: number;
  outstandingTotal: number;
  casesByStatus: LegalWorkCaseStatusItem[];
  casesByType: LegalWorkCaseTypeItem[];
  responsibles: LegalWorkResponsibleItem[];
  financeByStatus: LegalWorkFinanceItem[];
  deadlinesByType: LegalWorkDeadlineSummaryItem[];
  cases: LegalWorkCaseItem[];
  overdueDeadlines: LegalWorkDeadlineItem[];
  upcomingDeadlines: LegalWorkDeadlineItem[];
}

export interface CaseFinanceStatusItem {
  status: string;
  statusLabel: string;
  caseCount: number;
  feeTotal: number;
  paidTotal: number;
  expenseTotal: number;
  outstandingTotal: number;
  marginTotal: number;
  collectionRate: number;
  marginRate: number;
}

export interface CaseFinanceResponsibleItem {
  responsibleUserId?: number | null;
  responsibleName: string;
  caseCount: number;
  feeTotal: number;
  paidTotal: number;
  expenseTotal: number;
  outstandingTotal: number;
  marginTotal: number;
  collectionRate: number;
  marginRate: number;
}

export interface CaseFinanceItem {
  caseId: number;
  caseNumber: string;
  caseTitle: string;
  clientName: string;
  caseType: string;
  status: string;
  statusLabel: string;
  responsibleUserId?: number | null;
  responsibleName: string;
  createdAt: string;
  startDate?: string | null;
  dueDate?: string | null;
  feeAmount: number;
  paidTotal: number;
  expenseTotal: number;
  outstandingTotal: number;
  marginTotal: number;
  paymentRate: number;
  marginRate: number;
  financeState: string;
  financeStateLabel: string;
}

export interface CaseFinanceReport {
  generatedAt: string;
  from: string;
  to: string;
  statusFilter: string;
  responsibleUserIdFilter?: number | null;
  caseTypeFilter: string;
  limit: number;
  hasCompletePaymentVisibility: boolean;
  totalCases: number;
  activeCases: number;
  closedCases: number;
  feeTotal: number;
  paidTotal: number;
  expenseTotal: number;
  outstandingTotal: number;
  marginTotal: number;
  collectionRate: number;
  marginRate: number;
  fullyPaidCaseCount: number;
  partiallyPaidCaseCount: number;
  unpaidCaseCount: number;
  overpaidCaseCount: number;
  byStatus: CaseFinanceStatusItem[];
  byResponsible: CaseFinanceResponsibleItem[];
  items: CaseFinanceItem[];
}

export interface CaseSuccessStatusItem {
  status: string;
  statusLabel: string;
  caseCount: number;
  share: number;
}

export interface CaseSuccessResponsibleItem {
  responsibleUserId?: number | null;
  responsibleName: string;
  totalCases: number;
  completedCases: number;
  successfulCases: number;
  lostCases: number;
  inProgressCases: number;
  successRate: number;
}

export interface CaseSuccessTypeItem {
  caseType: string;
  totalCases: number;
  completedCases: number;
  successfulCases: number;
  lostCases: number;
  successRate: number;
}

export interface CaseSuccessItem {
  caseId: number;
  caseNumber: string;
  caseTitle: string;
  clientName: string;
  caseType: string;
  status: string;
  statusLabel: string;
  outcomeCategory: string;
  outcomeLabel: string;
  responsibleUserId?: number | null;
  responsibleName: string;
  createdAt: string;
  startDate?: string | null;
  dueDate?: string | null;
  daysInWork: number;
  isFinished: boolean;
}

export interface CaseSuccessReport {
  generatedAt: string;
  from: string;
  to: string;
  statusFilter: string;
  responsibleUserIdFilter?: number | null;
  caseTypeFilter: string;
  limit: number;
  totalCases: number;
  completedCases: number;
  successfulCases: number;
  lostCases: number;
  inProgressCases: number;
  onHoldCases: number;
  successRate: number;
  lossRate: number;
  completionRate: number;
  formulaNote: string;
  byStatus: CaseSuccessStatusItem[];
  byResponsible: CaseSuccessResponsibleItem[];
  byType: CaseSuccessTypeItem[];
  items: CaseSuccessItem[];
}

export interface CaseActivityReportItem {
  caseId: number;
  caseNumber: string;
  caseTitle: string;
  caseType: string;
  status: string;
  statusLabel: string;
  ownerId?: number | null;
  ownerType: string;
  ownerName: string;
  responsibleUserId?: number | null;
  responsibleName: string;
  createdAt: string;
  lastActivityAt: string;
  lastTaskAt?: string | null;
  lastViewedAt?: string | null;
  activityConfirmedAt?: string | null;
  daysWithoutActivity: number;
  activeTaskCount: number;
  completedTaskCount: number;
  inactivityRemindersEnabled: boolean;
  isInactive: boolean;
  isEscalated: boolean;
  reason: string;
}

export interface CaseActivityReport {
  generatedAt: string;
  inactivityDays: number;
  escalationDays: number;
  activity: string;
  totalVisibleCases: number;
  activeCaseCount: number;
  finishedCaseCount: number;
  inactiveCaseCount: number;
  escalatedCaseCount: number;
  disabledCaseCount: number;
  withActiveTasksCount: number;
  withoutResponsibleCount: number;
  items: CaseActivityReportItem[];
}

export interface CurrentCasesStatusItem {
  status: string;
  statusLabel: string;
  count: number;
  overdueCases: number;
  openTasks: number;
}

export interface CurrentCasesResponsibleItem {
  responsibleUserId?: number | null;
  responsibleName: string;
  caseCount: number;
  overdueCases: number;
  openTasks: number;
  overdueTasks: number;
  overdueDeadlines: number;
}

export interface CurrentCaseReportItem {
  caseId: number;
  caseNumber: string;
  caseTitle: string;
  caseType: string;
  clientName: string;
  status: string;
  statusLabel: string;
  responsibleUserId?: number | null;
  responsibleName: string;
  createdAt: string;
  startDate?: string | null;
  dueDate?: string | null;
  nextHearingAt?: string | null;
  daysInWork: number;
  daysUntilDue?: number | null;
  isOverdue: boolean;
  openTaskCount: number;
  overdueTaskCount: number;
  onApprovalTaskCount: number;
  activeDeadlineCount: number;
  overdueDeadlineCount: number;
  nextDeadlineAt?: string | null;
  nextDeadlineAllDay?: boolean;
  nextDeadlineLabel: string;
  lastActivityAt: string;
}

export interface CurrentCasesReport {
  generatedAt: string;
  asOf: string;
  statusFilter: string;
  responsibleUserIdFilter?: number | null;
  caseTypeFilter: string;
  limit: number;
  totalCurrentCases: number;
  openCases: number;
  onHoldCases: number;
  overdueCases: number;
  withoutResponsibleCount: number;
  withOpenTasksCount: number;
  withOverdueTasksCount: number;
  withOverdueDeadlinesCount: number;
  byStatus: CurrentCasesStatusItem[];
  byResponsible: CurrentCasesResponsibleItem[];
  items: CurrentCaseReportItem[];
}

export interface LawyerWorkloadItem {
  lawyerUserId?: number | null;
  lawyerName: string;
  activeCaseCount: number;
  openTaskCount: number;
  overdueTaskCount: number;
  onApprovalTaskCount: number;
  dueTodayTaskCount: number;
  dueSoonTaskCount: number;
  overdueDeadlineCount: number;
  activeDeadlineCount: number;
  plannedMinutes: number;
  plannedHours: number;
  workloadScore: number;
  isOverloaded: boolean;
  riskLabel: string;
  nearestTaskDueAt?: string | null;
  nearestDeadlineAt?: string | null;
  nearestDeadlineAllDay?: boolean;
}

export interface LawyerWorkloadReport {
  generatedAt: string;
  asOf: string;
  horizonDays: number;
  lawyerUserIdFilter?: number | null;
  limit: number;
  lawyerCount: number;
  totalActiveCases: number;
  totalOpenTasks: number;
  totalOverdueTasks: number;
  totalOverdueDeadlines: number;
  overloadedLawyerCount: number;
  totalPlannedHours: number;
  items: LawyerWorkloadItem[];
}

export interface OverdueProceduralDeadlineTypeItem {
  deadlineType: string;
  deadlineTypeLabel: string;
  count: number;
  criticalCount: number;
}

export interface OverdueProceduralDeadlineResponsibleItem {
  responsibleUserId?: number | null;
  responsibleName: string;
  count: number;
  criticalCount: number;
}

export interface OverdueProceduralDeadlineItem {
  deadlineId: number;
  caseId: number;
  caseNumber: string;
  caseTitle: string;
  clientName: string;
  responsibleUserId?: number | null;
  responsibleName: string;
  deadlineType: string;
  deadlineTypeLabel: string;
  title: string;
  description: string;
  dueAt: string;
  allDay?: boolean;
  daysOverdue: number;
  status: string;
  statusLabel: string;
  taskJournalItemId?: number | null;
  taskTitle: string;
  clientCaseDocumentId?: number | null;
  documentName: string;
  sourceType: string;
  sourceId?: number | null;
}

export interface OverdueProceduralDeadlinesReport {
  generatedAt: string;
  asOf: string;
  deadlineTypeFilter: string;
  responsibleUserIdFilter?: number | null;
  limit: number;
  totalOverdueCount: number;
  criticalOverdueCount: number;
  withoutResponsibleCount: number;
  byType: OverdueProceduralDeadlineTypeItem[];
  byResponsible: OverdueProceduralDeadlineResponsibleItem[];
  items: OverdueProceduralDeadlineItem[];
}

export interface TaskReportStatusItem {
  status: string;
  statusLabel: string;
  count: number;
  overdueCount: number;
  share: number;
}

export interface TaskReportResponsibleItem {
  assigneeUserId?: number | null;
  assigneeName: string;
  totalTasks: number;
  openTasks: number;
  closedTasks: number;
  overdueTasks: number;
  nearestDueAt?: string | null;
}

export interface TaskReportItem {
  taskId: number;
  clientId?: number | null;
  clientName: string;
  legalEntityId?: number | null;
  legalEntityName: string;
  clientCaseId?: number | null;
  clientCaseTitle: string;
  objectName: string;
  title: string;
  assigneeUserId?: number | null;
  assigneeName: string;
  authorName: string;
  dueAt: string;
  plannedDurationMinutes: number;
  type: string;
  typeLabel: string;
  priority: string;
  priorityLabel: string;
  status: string;
  statusLabel: string;
  result: string;
  isClosed: boolean;
  isOverdue: boolean;
  daysOverdue?: number | null;
  createdAt: string;
  updatedAt?: string | null;
}

export interface TaskReport {
  generatedAt: string;
  asOf: string;
  scope: 'open' | 'closed' | 'all' | string;
  assigneeUserIdFilter?: number | null;
  limit: number;
  totalTaskCount: number;
  openTaskCount: number;
  closedTaskCount: number;
  overdueTaskCount: number;
  dueTodayTaskCount: number;
  withoutAssigneeCount: number;
  byStatus: TaskReportStatusItem[];
  byResponsible: TaskReportResponsibleItem[];
  items: TaskReportItem[];
}

export interface DirectionReportItem {
  directionName: string;
  income: number;
  expense: number;
  netTotal: number;
  totalAmount: number;
  incomeCount: number;
  expenseCount: number;
  share: number;
}

export interface DirectionReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  directions: DirectionReportItem[];
}

export interface SalesPointReportItem {
  salesPointName: string;
  income: number;
  expense: number;
  netTotal: number;
  totalAmount: number;
  incomeCount: number;
  expenseCount: number;
  share: number;
}

export interface SalesPointReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  salesPoints: SalesPointReportItem[];
}

export interface VatReportItem {
  vatRate?: number | null;
  vatRateLabel: string;
  incomeBase: number;
  incomeVat: number;
  incomeGross: number;
  expenseBase: number;
  expenseVat: number;
  expenseGross: number;
  netVat: number;
  incomeCount: number;
  expenseCount: number;
}

export interface VatReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeAmountTotal: number;
  incomeVatTotal: number;
  expenseAmountTotal: number;
  expenseVatTotal: number;
  vatBalance: number;
  rates: VatReportItem[];
}

export interface PlanFactDay {
  date: string;
  planIncome: number;
  factIncome: number;
  incomeVariance: number;
  planExpense: number;
  factExpense: number;
  expenseVariance: number;
  planNetTotal: number;
  factNetTotal: number;
  netVariance: number;
}

export interface PlanFactReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  planIncome: number;
  factIncome: number;
  incomeVariance: number;
  incomeCompletionPercent: number;
  planExpense: number;
  factExpense: number;
  expenseVariance: number;
  expenseExecutionPercent: number;
  planNetTotal: number;
  factNetTotal: number;
  netVariance: number;
  days: PlanFactDay[];
}

export interface AdvanceReportItem {
  counterpartyName: string;
  incomeTotal: number;
  expenseTotal: number;
  recognizedTotal: number;
  unrecognizedTotal: number;
  unallocatedBalanceTotal: number;
  incomeCount: number;
  expenseCount: number;
  recognizedCount: number;
  unrecognizedCount: number;
  unallocatedBalanceCount: number;
}

export interface AdvanceReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  recognizedTotal: number;
  unrecognizedTotal: number;
  unallocatedBalanceTotal: number;
  recognizedCount: number;
  unrecognizedCount: number;
  unallocatedBalanceCount: number;
  counterparties: AdvanceReportItem[];
}

export interface PaymentPriorityReportItem {
  priority?: number | null;
  priorityLabel: string;
  income: number;
  expense: number;
  netTotal: number;
  totalAmount: number;
  incomeCount: number;
  expenseCount: number;
  share: number;
}

export interface PaymentPriorityReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  priorities: PaymentPriorityReportItem[];
}

export interface PaidAccountReportItem {
  paidAccountName: string;
  income: number;
  expense: number;
  netTotal: number;
  totalAmount: number;
  incomeCount: number;
  expenseCount: number;
  share: number;
}

export interface PaidAccountReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  accounts: PaidAccountReportItem[];
}

export interface PaidInvoiceReportItem {
  paidInvoiceNumber: string;
  income: number;
  expense: number;
  netTotal: number;
  operationTotal: number;
  paidAmountTotal: number;
  incomeCount: number;
  expenseCount: number;
  share: number;
}

export interface PaidInvoiceReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  paidAmountTotal: number;
  invoices: PaidInvoiceReportItem[];
}

export interface InvoiceStatusReportItem {
  status: InvoiceWorkflowStatus | string;
  statusLabel: string;
  invoiceCount: number;
  incomeCount: number;
  expenseCount: number;
  paidCount: number;
  overdueCount: number;
  totalAmount: number;
  paidAmount: number;
  outstandingAmount: number;
  share: number;
}

export interface InvoiceStatusReport {
  from: string;
  to: string;
  invoiceCount: number;
  incomeCount: number;
  expenseCount: number;
  paidCount: number;
  overdueCount: number;
  totalAmount: number;
  paidAmount: number;
  outstandingAmount: number;
  statuses: InvoiceStatusReportItem[];
}

export interface ActStatusReportItem {
  workflowStatus: ActWorkflowStatus | string;
  workflowStatusLabel: string;
  actCount: number;
  createdCount: number;
  transferredCount: number;
  signedCount: number;
  terminatedCount: number;
  totalAmount: number;
  signedAmount: number;
  pendingAmount: number;
  share: number;
}

export interface ActStatusReport {
  from: string;
  to: string;
  actCount: number;
  createdCount: number;
  transferredCount: number;
  signedCount: number;
  terminatedCount: number;
  totalAmount: number;
  signedAmount: number;
  pendingAmount: number;
  statuses: ActStatusReportItem[];
}

export interface ContractStatusReportItem {
  status: ContractStatus | string;
  statusLabel: string;
  contractCount: number;
  openEndedCount: number;
  expiringCount: number;
  totalAmount: number;
  share: number;
}

export interface ContractStatusReport {
  from: string;
  to: string;
  contractCount: number;
  draftCount: number;
  notSignedCount: number;
  onSigningCount: number;
  concludedCount: number;
  terminatedCount: number;
  cancelledCount: number;
  openEndedCount: number;
  totalAmount: number;
  activeAmount: number;
  closedAmount: number;
  statuses: ContractStatusReportItem[];
}

export interface PaymentOrderReportItem {
  paymentOrderNumber: string;
  income: number;
  expense: number;
  netTotal: number;
  totalAmount: number;
  incomeCount: number;
  expenseCount: number;
  share: number;
}

export interface PaymentOrderReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  orders: PaymentOrderReportItem[];
}

export interface PaymentPurposeReportItem {
  purpose: string;
  income: number;
  expense: number;
  netTotal: number;
  totalAmount: number;
  incomeCount: number;
  expenseCount: number;
  share: number;
}

export interface PaymentPurposeReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  purposes: PaymentPurposeReportItem[];
}

export interface MatchStatusReportItem {
  status: MoneyOperationMatchStatus;
  statusLabel: string;
  income: number;
  expense: number;
  netTotal: number;
  totalAmount: number;
  incomeCount: number;
  expenseCount: number;
  operationCount: number;
  share: number;
}

export interface MatchStatusReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  operationCount: number;
  matchedCount: number;
  needsAttentionCount: number;
  statuses: MatchStatusReportItem[];
}

export interface JournalStatusReportItem {
  status: MoneyOperationJournalStatus;
  statusLabel: string;
  income: number;
  expense: number;
  netTotal: number;
  totalAmount: number;
  incomeCount: number;
  expenseCount: number;
  operationCount: number;
  share: number;
}

export interface JournalStatusReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  operationCount: number;
  postedCount: number;
  processingCount: number;
  errorCount: number;
  statuses: JournalStatusReportItem[];
}

export interface CurrencyReportItem {
  currency: string;
  income: number;
  expense: number;
  netTotal: number;
  totalAmount: number;
  incomeCount: number;
  expenseCount: number;
  share: number;
}

export interface CurrencyReport {
  from: string;
  to: string;
  source?: MoneyOperationSource | null;
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  currencies: CurrencyReportItem[];
}

export interface CashOrderReportItem {
  status: CashOrderStatus;
  statusLabel: string;
  incomingTotal: number;
  outgoingTotal: number;
  netTotal: number;
  totalAmount: number;
  incomingCount: number;
  outgoingCount: number;
  orderCount: number;
  share: number;
}

export interface CashOrderReport {
  from: string;
  to: string;
  postedIncomingTotal: number;
  postedOutgoingTotal: number;
  postedNetTotal: number;
  orderCount: number;
  draftCount: number;
  postedCount: number;
  cancelledCount: number;
  statuses: CashOrderReportItem[];
}

export interface BankStatementImportReportItem {
  status: string;
  statusLabel: string;
  batchCount: number;
  rowsRead: number;
  createdRows: number;
  skippedRows: number;
  errorRows: number;
  rollbackRows: number;
  share: number;
}

export interface BankStatementImportReport {
  from: string;
  to: string;
  batchCount: number;
  rowsReadTotal: number;
  createdRowsTotal: number;
  skippedRowsTotal: number;
  errorRowsTotal: number;
  rollbackRowsTotal: number;
  appliedCount: number;
  appliedWithErrorsCount: number;
  rolledBackCount: number;
  rollbackBlockedCount: number;
  statuses: BankStatementImportReportItem[];
}

export interface SpreadsheetImportReportItem {
  status: string;
  statusLabel: string;
  batchCount: number;
  fileCount: number;
  totalRows: number;
  createdRows: number;
  updatedRows: number;
  skippedRows: number;
  errorRows: number;
  rollbackRows: number;
  share: number;
}

export interface SpreadsheetImportReport {
  from: string;
  to: string;
  batchCount: number;
  fileCount: number;
  totalRows: number;
  createdRows: number;
  updatedRows: number;
  skippedRows: number;
  errorRows: number;
  rollbackRows: number;
  appliedCount: number;
  appliedWithErrorsCount: number;
  rolledBackCount: number;
  rolledBackWithConflictsCount: number;
  statuses: SpreadsheetImportReportItem[];
}

export interface BankStatementImportCreatedOperation {
  id: number;
  date: string;
  direction: MoneyOperationDirection;
  amount: number;
  currency?: string | null;
  counterpartyName?: string | null;
  paymentOrderNumber?: string | null;
  matchStatus?: MoneyOperationMatchStatus;
}

export interface BankStatementImportResult {
  batchId?: number | null;
  rowsRead: number;
  created: number;
  skipped: number;
  errors: string[];
  operations: BankStatementImportCreatedOperation[];
}

export interface BankStatementAutoImportFileResult {
  fileName: string;
  batchId?: number | null;
  rowsRead: number;
  created: number;
  skipped: number;
  errors: string[];
}

export interface BankStatementAutoImportRunResult {
  enabled: boolean;
  folderPath?: string | null;
  fileMask: string;
  checkedAt: string;
  filesFound: number;
  filesImported: number;
  rowsRead: number;
  created: number;
  skipped: number;
  errors: string[];
  files: BankStatementAutoImportFileResult[];
}

export interface BankStatementImportBatch {
  id: number;
  companyId?: number | null;
  companyName?: string | null;
  moneyAccountId?: number | null;
  moneyAccountName?: string | null;
  periodFrom?: string | null;
  periodTo?: string | null;
  fileName: string;
  status: string;
  rowsRead: number;
  createdRows: number;
  skippedRows: number;
  errorRows: number;
  rollbackRows: number;
  createdAt: string;
  rolledBackAt?: string | null;
}

export interface BankStatementImportRow {
  id: number;
  rowNumber: number;
  status: string;
  message?: string | null;
  moneyOperationId?: number | null;
  date: string;
  direction: MoneyOperationDirection;
  amount: number;
  currency?: string | null;
  accountName?: string | null;
  counterpartyName?: string | null;
  purpose?: string | null;
  paymentOrderNumber?: string | null;
  createdAt: string;
  rolledBackAt?: string | null;
}

export interface BankStatementImportBatchDetail extends BankStatementImportBatch {
  fileHash: string;
  fileSize: number;
  errorSummary?: string | null;
  rowsTotal?: number;
  rowsPage?: number;
  rowsPageSize?: number;
  rowsSearch?: string | null;
  rowsMatched?: number | null;
  hasReprocessableRows?: boolean;
  rows: BankStatementImportRow[];
}

export interface BankStatementImportRollbackResult {
  batchId: number;
  status: string;
  deletedOperations: number;
  skippedRows: number;
  messages: string[];
}

export interface PaymentsListSummary {
  income: number;
  expense: number;
  balance: number;
  incomeCount: number;
  expenseCount: number;
  total: number;
}

export type ClientBalanceTransactionType =
  | 'Overpayment'
  | 'CreditApplied'
  | 'ManualAdjustment'
  | 'Refund'
  | 'AdvanceFromCancelledInvoice'
  | 'UnallocatedAdvance'
  | 'LateReceiptCredit'
  | 'TerminationCredit';

export type ClientBalanceDirection = 'Credit' | 'Debit';

export interface ClientReconciliationLateReceipt {
  id: number;
  invoiceId: number;
  invoiceNumber: string;
  contractId: number;
  caseId?: number | null;
  sellerCompanyId: number;
  receiptDate: string;
  amount: number;
  balanceTransactionId?: number | null;
  refundId?: number | null;
  refundDate?: string | null;
}

export interface ClientReconciliationVersion {
  id: string;
  contractId: number;
  receiptId: number;
  refundId: number;
  periodFrom: string;
  periodTo: string;
  preparedAtUtc: string;
  emailDelivery?: ClientReconciliationEmailDelivery | null;
  signature?: ClientReconciliationSignature | null;
}

export interface ClientReconciliationSignature {
  taskId?: number | null;
  dueAtUtc?: string | null;
  documentId?: number | null;
  documentVersion?: number | null;
  documentCaseId?: number | null;
  recordedAtUtc?: string | null;
  escalatedAtUtc?: string | null;
}

export interface ClientReconciliationEmailDelivery {
  state: 'Sending' | 'Sent' | 'Unavailable' | 'Uncertain';
  recipient: string;
  requestedAtUtc: string;
  checkedAtUtc?: string | null;
}

export interface ClientReconciliationEmailPreview {
  recipient: string;
  periodFrom: string;
  periodTo: string;
  previousAttemptId?: string | null;
}

export interface ContractTerminationFinalActEmail {
  recipient?: string | null;
  periodFrom: string;
  periodTo: string;
  confirmation?: string | null;
  delivery?: ClientReconciliationEmailDelivery | null;
}

export interface ContractTerminationFinalActSignature {
  reviewVersion?: string | null;
  periodFrom?: string | null;
  periodTo?: string | null;
  signedAtUtc?: string | null;
  document?: ContractTerminationConfirmation | null;
  managerAssigned?: boolean;
  reviewTaskId?: number | null;
}

export interface SaveClientReconciliationVersion {
  companyId: number;
  contractId: number;
  receiptId: number;
  refundId: number;
  periodFrom: string;
  periodTo: string;
  openingBalance: number;
  reviewed: boolean;
  rows: Array<{
    date: string;
    sourceKind: string;
    sourceId: number;
    documentNumber: string;
    description: string;
    debit: number;
    credit: number;
  }>;
}

export interface ClientBalanceSummary {
  clientId?: number | null;
  legalEntityId?: number | null;
  balance: number;
}

export interface ClientBalanceTransaction {
  id: number;
  clientId?: number | null;
  legalEntityId?: number | null;
  sellerCompanyId?: number | null;
  invoiceId?: number | null;
  paymentId?: number | null;
  amount: number;
  type: ClientBalanceTransactionType;
  direction: ClientBalanceDirection;
  description: string;
  externalKey?: string | null;
  createdAt: string;
  createdByUserName?: string | null;
}

export interface ApplyClientBalanceResult {
  appliedAmount: number;
  balance: number;
}

export interface ManagedBalanceApplicationResult extends ApplyClientBalanceResult {
  requestId: string;
  isReplay: boolean;
}

export interface BalanceApplicationCommand {
  paymentId: number;
  amount: number;
  description?: string | null;
  sourcePaymentId?: number | null;
}

export type BalanceApplicationInspection = {
  requestId: string;
  paymentId: number;
} & (
  | { state: 'Unconfirmed'; result: null }
  | { state: 'Cancelled'; result: null }
  | { state: 'Committed'; result: ApplyClientBalanceResult & { requestId: string; isReplay: true } }
);

export interface IncomeType {
  id: number;
  name: string;
  description: string;
  colorHex: string;
  isActive: boolean;
  createdAt: string;
  paymentType: PaymentKind;
}

export interface PaymentSource {
  id: number;
  name: string;
  description: string;
  colorHex: string;
  isActive: boolean;
  createdAt: string;
}

export interface ServiceDictionaryItem {
  id: number;
  name: string;
  description: string;
  unit?: string;
  defaultPrice?: number;
  categoryId?: number | null;
  category?: ServiceCategoryDictionaryItem | null;
  colorHex: string;
  isActive: boolean;
  createdAt: string;
}

export interface ServiceCategoryDictionaryItem {
  id: number;
  name: string;
  description: string;
  colorHex: string;
  isActive: boolean;
  createdAt: string;
}

export interface ClientStatus {
  id: number;
  name: string;
  description: string;
  colorHex: string;
  isActive: boolean;
  createdAt: string;
  systemKey?: 'client' | 'supplier' | 'creditor' | string | null;
}

export interface PaymentStatusEntity {
  id: number;
  name: string;
  description: string;
  colorHex: string;
  isActive: boolean;
  createdAt: string;
}

export interface DocumentStatusEntity {
  id: number;
  code: DocumentStatusCode;
  name: string;
  description: string;
  colorHex: string;
  isActive: boolean;
  useForInvoices: boolean;
  useForActs: boolean;
  useForContracts: boolean;
  sortOrder: number;
  createdAt: string;
}

export type DocumentStatusCode =
  | InvoiceWorkflowStatus
  | ActWorkflowStatus
  | ContractStatus;

export type ActStatus = 'Created' | 'Transferred' | 'Signed' | 'Terminated';
export type ActWorkflowStatus =
  | 'Draft'
  | 'NotSigned'
  | 'RequiresClientSignature'
  | 'OnApproval'
  | 'Approved'
  | 'ApprovalRejected'
  | 'NeedsCorrection'
  | 'OnSigning'
  | 'Signed'
  | 'Cancelled';
export type ActCreationMode = 'Manual' | 'Full' | 'Partial';
export type DocumentKind = 'Invoice' | 'Accrual' | 'Payment';
export type PaymentAdvanceReviewStatus =
  | 'None'
  | 'RequiresDecision'
  | 'AcceptedAsAdvance'
  | 'Allocated'
  | 'Ignored'
  | 'Refunded';

export interface ActLineItem {
  id?: number | null;
  invoiceLineItemId?: number | null;
  sourceKey: string;
  sourceSortOrder?: number | null;
  name: string;
  quantity: number;
  unit: string;
  price: number;
  /** Код ставки НДС «в том числе»: none, 0, 5, 7, 10, 20, 22; пусто — ставка не задана. */
  vatRate?: string | null;
}

export interface ActCorrectionLink {
  id: number;
  number: string;
  date: string;
  amount: number;
  workflowStatus?: ActWorkflowStatus;
}

export interface Act {
  id: number;
  number: string;
  title?: string | null;
  date: string;
  amount: number;
  creationMode?: ActCreationMode;
  invoiceNumber?: string | null;
  invoiceId?: number | null;
  originalActId?: number | null;
  originalActNumber?: string | null;
  type?: PaymentKind | null;
  contractId?: number | null;
  /** Выбранная собственная компания-продавец; пусто — компания по умолчанию. */
  sellerCompanyId?: number | null;
  sellerBranchId?: number | null;
  /** Реквизиты продавца зафиксированы при выдаче документа и больше не меняются. */
  sellerFrozen?: boolean;
  sellerSnapshotPolicy?: 'first-file' | 'on-create' | null;
  sellerSnapshotInfo?: DocumentSellerSnapshotInfo | null;
  counterpartyInn?: string | null;
  status: ActStatus;
  workflowStatus?: ActWorkflowStatus;
  sentForSigningAt?: string | null;
  signedAt?: string | null;
  cancelledAt?: string | null;
  cancelledByUserId?: number | null;
  cancelledReason?: string | null;
  clientId?: number | null;
  clientName?: string | null;
  legalEntityId?: number | null;
  legalEntityName?: string | null;
  legalEntityInn?: string | null;
  responsibleId?: number | null;
  responsibleName?: string | null;
  responsibles?: InvoiceResponsible[];
  comment?: string | null;
  lineItems?: ActLineItem[];
  correctionActs?: ActCorrectionLink[];
  createdAt: string;
  updatedAt?: string | null;
  auditCreatedByUserId?: number | null;
  auditCreatedByUserName?: string | null;
  auditUpdatedAt?: string | null;
  auditUpdatedByUserId?: number | null;
  auditUpdatedByUserName?: string | null;
  auditIsDeleted?: boolean;
  auditDeletedAt?: string | null;
  auditDeletedByUserId?: number | null;
  auditDeletedByUserName?: string | null;
}

export interface DocumentSellerSnapshotInfo {
  companyName?: string | null;
  branchName?: string | null;
  frozenAtUtc?: string | null;
  freezeReason?: 'first-file' | 'on-create' | null;
  legacyImages: boolean;
  imagePrintDefaults?: import('./documentImagePrint').CompanyDocumentImagePrintDefaults | null;
  imagePrintDefaultsFrozen?: boolean;
}

export interface DocumentSellerCreateSelection {
  sellerCompanyId?: number | null;
  sellerBranchId?: number | null;
}

export interface ActInput extends DocumentSellerCreateSelection {
  number: string;
  title?: string | null;
  date: string;
  amount: number;
  creationMode?: ActCreationMode;
  invoiceNumber?: string | null;
  invoiceId?: number | null;
  contractId?: number | null;
  counterpartyInn?: string | null;
  status: ActStatus;
  workflowStatus?: ActWorkflowStatus;
  clientId?: number | null;
  legalEntityId?: number | null;
  responsibleId?: number | null;
  comment?: string | null;
  lineItems?: Array<Pick<ActLineItem, 'sourceKey' | 'quantity'> & Partial<Pick<ActLineItem, 'name' | 'unit' | 'price' | 'vatRate'>>>;
}

export interface ActSummaryBucket {
  amount: number;
  count: number;
}

export interface ActsSummary {
  created: ActSummaryBucket;
  transferred: ActSummaryBucket;
  signed: ActSummaryBucket;
  terminated: ActSummaryBucket;
  totalAmount: number;
  totalCount: number;
}

export interface ActResponsible {
  id: number;
  fullName: string;
}

export interface ContractClient {
  id: number;
  name: string;
  company?: string | null;
  clientStatusId?: number | null;
  clientStatus?: ClientStatus | null;
  comment?: string | null;
}

export interface ContractLegalEntity {
  id: number;
  shortName: string;
  fullName?: string | null;
  inn?: string | null;
  kpp?: string | null;
  comment?: string | null;
}

export type ContractBillingMode = 'Fixed' | 'Actual';
export type ContractStatus =
  | 'Draft'
  | 'NotSigned'
  | 'RequiresClientSignature'
  | 'OnApproval'
  | 'Approved'
  | 'ApprovalRejected'
  | 'NeedsCorrection'
  | 'OnSigning'
  | 'Concluded'
  | 'Terminated'
  | 'Cancelled';

export interface Contract {
  id: number;
  waitingForTerminationConfirmation?: boolean;
  hasTerminationRefund?: boolean;
  hasTerminationBalanceCredit?: boolean;
  sellerCompanyId?: number | null;
  sellerBranchId?: number | null;
  /** Реквизиты стороны договора зафиксированы при выдаче документа. */
  sellerFrozen?: boolean;
  sellerSnapshotPolicy?: 'first-file' | 'on-create' | null;
  sellerSnapshotInfo?: DocumentSellerSnapshotInfo | null;
  number: string;
  title?: string | null;
  date: string;
  startDate?: string | null;
  description?: string | null;
  billingMode: ContractBillingMode;
  status?: ContractStatus;
  sentForSigningAt?: string | null;
  concludedAt?: string | null;
  isOpenEnded: boolean;
  amount?: number | null;
  validUntil?: string | null;
  terminationDate?: string | null;
  terminationReason?: string | null;
  terminationTerms?: string | null;
  terminationFinancialTerms?: string | null;
  cancelledAt?: string | null;
  cancelledReason?: string | null;
  createdAt: string;
  updatedAt?: string | null;
  auditCreatedByUserId?: number | null;
  auditCreatedByUserName?: string | null;
  auditUpdatedAt?: string | null;
  auditUpdatedByUserId?: number | null;
  auditUpdatedByUserName?: string | null;
  auditIsDeleted?: boolean;
  auditDeletedAt?: string | null;
  auditDeletedByUserId?: number | null;
  auditDeletedByUserName?: string | null;
  invoiceAmountTotal: number;
  actAmountTotal: number;
  paymentAmountTotal: number;
  clients: ContractClient[];
  legalEntities?: ContractLegalEntity[];
  actIds?: number[];
  invoiceIds?: number[];
  paymentIds?: number[];
}

export interface ContractTerminationCheck {
  hasUnpaidInvoices: boolean;
  unpaidInvoiceCount?: number | null;
  unpaidInvoiceAmount?: number | null;
  invoices?: ContractTerminationInvoice[] | null;
  canEditInstallmentDecisions?: boolean;
  version: string;
  draft?: SavedContractTerminationDraft | null;
}

export interface ContractTerminationInvoice {
  paymentId: number;
  number?: string | null;
  date: string;
  amount: number;
  paidAmount?: number | null;
  outstandingAmount?: number | null;
  status: PaymentStatus;
  needsVerification: boolean;
  installments: ContractTerminationInstallment[];
  installmentSuspension?: ContractTerminationInstallmentSuspension | null;
  accrualReversal?: InvoiceAccrualReversal | null;
}

export interface ContractTerminationInstallmentSuspension {
  id: string;
  suspendedAtUtc: string;
  canResume: boolean;
}

export interface ContractTerminationScheduleState {
  suspension?: ContractTerminationInstallmentSuspension | null;
  draftVersion?: string | null;
}

export interface ContractTerminationSettlementPreview {
  paymentId: number;
  invoiceNumber?: string | null;
  acts?: ContractTerminationClosingAct[] | null;
  actsNeedReview: boolean;
  calculation?: ContractTerminationReversalPreview | null;
  calculationIssue?: string | null;
  postingVersion?: string | null;
  postingIssue?: string | null;
}

export interface ContractTerminationReconciliation {
  companyName: string;
  counterpartyName: string;
  from: string;
  through: string;
  openingBalance: number;
  charged: number;
  adjustments: number;
  paid: number;
  returnedOrCredited: number;
  balance: number;
  rows: ContractTerminationReconciliationRow[];
  reviewVersion?: string | null;
}

export interface ContractTerminationReconciliationRow {
  date: string;
  kind: 'invoice' | 'act' | 'linkedAct' | 'accrual' | 'adjustment' | 'receipt' | 'payment' | 'lateReceipt'
    | 'refund' | 'creditTransfer' | 'creditApplied' | 'offsetTransfer' | 'offsetApplied';
  sourceId: number;
  number?: string | null;
  amount: number;
  debit: number;
  credit: number;
}

export interface ContractTerminationReconciliationVersion {
  id: string;
  periodFrom: string;
  periodTo: string;
  preparedAtUtc: string;
  emailDelivery?: ClientReconciliationEmailDelivery | null;
  signatureRecordedAtUtc?: string | null;
  objection?: ContractTerminationReconciliationObjection | null;
  signatureFollowUp?: {
    dueAtUtc?: string | null;
    escalatedAtUtc?: string | null;
    waiting: boolean;
  } | null;
}

export interface ContractTerminationReconciliationObjection {
  details: string;
  recordedAtUtc: string;
  resolvedAtUtc?: string | null;
  resolutionVersionId?: string | null;
  escalatedAtUtc?: string | null;
  rejectedAtUtc?: string | null;
  disputedAmount?: number | null;
  protocolRecordedAtUtc?: string | null;
}

export interface ContractTerminationReconciliationDisputeDocument {
  caseId: number;
  documentId: number;
  documentVersion: number;
}

export interface ContractTerminationReconciliationDisputeFiles {
  signedAct: ContractTerminationConfirmation;
  protocol: ContractTerminationConfirmation;
}

export interface ContractTerminationDisputeProtocolInput {
  signedAct: ContractTerminationReconciliationDisputeDocument;
  protocol: ContractTerminationReconciliationDisputeDocument;
  details?: string;
  disputedAmount?: number;
}

export interface ContractTerminationReconciliationRejection {
  subject: string;
  body: string;
  recordedAtUtc: string;
}

export type ContractTerminationWorkMode = 'all' | 'selected' | 'none';

export interface ContractTerminationWorkLineInput {
  taskId?: number;
  description?: string;
  unit?: string;
  quantity: number;
  rate: number;
  useRecordedTime: boolean;
  serviceId?: number;
}

export interface ContractTerminationWorkCalculation {
  draftId: string;
  draftVersion: string;
  version: string;
  mode: ContractTerminationWorkMode;
  decisionNote: string;
  lines: ContractTerminationWorkLineInput[];
  resultVersion?: string;
}

export interface ContractTerminationWorkResult {
  workTotal: number;
  paidTotal: number;
  difference: number;
  settlement: 'debt' | 'overpayment' | 'balanced';
  mode: ContractTerminationWorkMode;
  decisionNote?: string | null;
  confirmedAtUtc?: string | null;
  lines: Array<{ taskId?: number | null; description: string; unit: string; quantity: number; rate: number;
    amount: number; workSeconds?: number | null; serviceId?: number | null }>;
}

export interface ContractTerminationWorkReview {
  date: string;
  version: string;
  paidTotal: number;
  tasks: Array<{ id: number; title: string; caseTitle?: string | null; status: string; canInclude: boolean;
    completedOn?: string | null; workSeconds: number; hasCompleteTime: boolean; reviewNote?: string | null }>;
  tariffs: Array<{ id: number; name: string; unit: string; price: number }>;
  saved?: ContractTerminationWorkResult | null;
  needsReview: boolean;
  serviceAct?: ContractTerminationServiceAct | null;
  dispute?: ContractTerminationWorkDispute | null;
}

export interface ContractTerminationRemainderInvoice {
  paymentId: number;
  number: string;
  basisActId: number;
  amount: number;
  dueDate: string;
}

export interface ContractTerminationScheduleReceipt {
  paymentId: number;
  invoicePaymentId: number;
  amount: number;
  dueDate: string;
  retiredPaymentIds: number[];
  draftVersion?: string | null;
}

export interface RequestContractTerminationRefund {
  draftId: string;
  draftVersion: string;
  reconciliationVersionId: string;
  signatureExceptionId?: string | null;
  version: string;
  moneyAccountId: number;
  assigneeId: number;
  detailsDocumentId: number;
  detailsDocumentVersion: number;
  recipientName: string;
  recipientAccount: string;
  dueDate?: string;
  replaceBalanceCredit?: boolean;
  split?: {
    refundAmount: number;
    consentDocumentId: number;
    consentDocumentVersion: number;
    confirmedConsent: boolean;
    targetContractId?: number;
    targetInvoicePaymentId?: number;
  };
}

type ContractTerminationRefundOption = { id: number; name: string };

export interface ContractTerminationRefundOrder {
  taskId: number;
  dueAtUtc: string;
  number?: string | null;
  orderDate?: string | null;
  canRecord: boolean;
}

export interface ContractTerminationRefundReceipt {
  taskId: number;
  amount: number;
  purpose: string;
  recipientAccountTail: string;
  detailsDocumentId: number;
  detailsCaseId: number;
  dueAtUtc: string;
  debitOperationId?: number | null;
  followUpTaskId?: number | null;
  finalBalance?: number | null;
  finalDate?: string | null;
  draftVersion?: string | null;
  remainderAmount?: number | null;
  remainderPosted?: boolean;
  remainderIsOffset?: boolean;
  paymentOrder?: ContractTerminationRefundOrder | null;
}

export interface ContractTerminationRefundDetails {
  taskId: number;
  caseId: number;
  assignee: string;
  dueAtUtc: string;
  requestedAtUtc: string;
  letter: string;
  confirmation?: ContractTerminationConfirmation | null;
  canConfirm: boolean;
  suggestBalanceCredit: boolean;
}

export interface ContractTerminationRefund {
  detailsRequest?: ContractTerminationRefundDetails | null;
  offer?: { amount: number; reconciliationVersionId: string; signatureExceptionId?: string | null; earliestDueDate: string;
    bankAccounts: ContractTerminationRefundOption[]; accountants: ContractTerminationRefundOption[]; version: string;
    hasBalanceCredit?: boolean; offsetTargets?: ContractTerminationOffsetTarget[]; hasMoreTargets?: boolean } | null;
  receipt?: ContractTerminationRefundReceipt | null;
  message: string;
}

export interface RequestContractTerminationBalanceCredit {
  draftId: string;
  draftVersion: string;
  reconciliationVersionId: string;
  signatureExceptionId?: string | null;
  version: string;
  consentDocumentId: number;
  consentDocumentVersion: number;
  assigneeId: number;
  confirmedConsent: boolean;
  targetContractId?: number;
  targetInvoicePaymentId?: number;
}

export interface ContractTerminationOffsetTarget {
  contractId: number;
  contractNumber: string;
  invoicePaymentId: number;
  invoiceNumber: string;
  outstanding: number;
}

export interface ContractTerminationBalanceCreditReceipt {
  amount: number;
  assigneeId: number;
  consent?: ContractTerminationConfirmation | null;
  balanceTransactionId?: number | null;
  followUpTaskId?: number | null;
  draftVersion: string;
  targetContractId?: number | null;
  targetInvoicePaymentId?: number | null;
}

export interface ContractTerminationBalanceCredit {
  offer?: { amount: number; reconciliationVersionId: string; signatureExceptionId?: string | null;
    accountants: ContractTerminationRefundOption[]; version: string;
    offsetTargets?: ContractTerminationOffsetTarget[]; hasMoreTargets?: boolean } | null;
  receipt?: ContractTerminationBalanceCreditReceipt | null;
  message: string;
}

export interface ContractTerminationDebt {
  workTotal: number;
  paidTotal: number;
  debt: number;
  reconciliationBalance: number;
  outstanding: number;
  shortfall: number;
  excess: number;
  invoices: Array<{ paymentId: number; number?: string | null; paidAmount: number; outstandingAmount: number;
    dueDate: string; installments: ContractTerminationInstallment[] }>;
  message: string;
  version?: string | null;
  reconciliationVersionId?: string | null;
  signatureExceptionId?: string | null;
  confirmedAtUtc?: string | null;
  draftVersion?: string | null;
  remainderOffer?: { basisActId: number; basisActNumber: string; amount: number; issueDate: string; version: string } | null;
  remainderInvoice?: ContractTerminationRemainderInvoice | null;
  scheduleOffer?: { invoicePaymentId: number; number: string; amount: number; oldOutstanding: number;
    unpaidCount: number; earliestDueDate: string; version: string } | null;
  scheduleReplacement?: ContractTerminationScheduleReceipt | null;
}

export type ContractTerminationWorkDisputeAction = 'details' | 'meeting' | 'manager';

export interface ContractTerminationWorkDispute {
  id: string;
  action: ContractTerminationWorkDisputeAction;
  details: string;
  caseId: number;
  caseTitle: string;
  taskId: number;
  openedAtUtc: string;
  deliveryState?: 'Sending' | 'Sent' | 'Unavailable' | 'Uncertain' | null;
  resolvedAtUtc?: string | null;
  resolutionNote?: string | null;
  evidence?: ContractTerminationConfirmation | null;
  letter?: { recipient: string; subject: string; body: string; version: string } | null;
}

export interface ContractTerminationWorkDisputeMutation {
  draftVersion: string;
  dispute: ContractTerminationWorkDispute;
}

export interface ContractTerminationServiceAct {
  state: 'available' | 'draft' | 'covered' | 'not-required' | 'review';
  message: string;
  actId?: number | null;
  number?: string | null;
  invoiceNumber?: string | null;
  version?: string | null;
}

export interface ContractTerminationReconciliationSignatureException {
  eligibleAfterUtc?: string | null;
  canApprove: boolean;
  approvalId?: string | null;
  correspondence?: ContractTerminationConfirmation | null;
}

export interface ContractTerminationReconciliationAcceptance {
  id: string;
  archivedBalance: number;
  proposedBalance: number;
  reason: string;
  requestedAtUtc: string;
  decision?: 'approved' | 'returned' | null;
  decisionComment?: string | null;
  decidedAtUtc?: string | null;
  canDecide: boolean;
  snapshot: ContractTerminationReconciliation;
}

export interface ContractTerminationClosingAct {
  id: number;
  number: string;
  date: string;
  amount: number;
  workflowStatus: ActWorkflowStatus;
  isCorrection: boolean;
  linkedToInvoice: boolean;
  requiresDocumentReview: boolean;
}

export interface ContractTerminationReversalPreview {
  invoiceAmount: number;
  currentAccrual: number;
  adjustment: number;
  adjustedAccrual: number;
  recordedPayments: number;
  balance: number;
  items: Array<{
    paymentId: number;
    dueDate: string;
    scheduledAmount: number;
    recordedPayments: number;
    adjustment: number;
  }>;
}

export interface ContractTerminationInstallment {
  paymentId: number;
  dueDate: string;
  paidDate?: string | null;
  amount: number;
  paidAmount: number;
  outstandingAmount: number;
  accrualAdjustment?: number | null;
  status: PaymentStatus;
}

export interface ContractTerminationInstallmentDecision {
  paymentId: number;
  action: 'CancelRemaining' | 'Suspend' | 'KeepActive';
}

export interface SavedContractTerminationDraft {
  id: string;
  version: string;
  step: 'Conditions' | 'WorkDispute';
  terminationDate?: string | null;
  terms?: string | null;
  reason?: string | null;
  financialTerms?: string | null;
  updatedAtUtc: string;
  needsReview: boolean;
  hasConfirmation?: boolean;
  confirmation?: ContractTerminationConfirmation | null;
  confirmationRequest?: ContractTerminationConfirmationRequest | null;
  installmentDecisions?: ContractTerminationInstallmentDecision[] | null;
  installmentDecisionsNeedReview?: boolean;
}

export interface ContractTerminationConfirmationRequest {
  id: string;
  deliveryState: 'Sending' | 'Sent' | 'Unavailable' | 'Uncertain';
  requestedAtUtc: string;
  replyDueAtUtc: string;
  taskId?: number | null;
  waiting: boolean;
}

export interface ContractTerminationConfirmationPreview {
  caseId: number;
  recipient: string;
  subject: string;
  body: string;
  version: string;
}

export interface ContractTerminationConfirmation {
  id: number;
  caseId: number;
  caseTitle: string;
  fileName: string;
  version: number;
}

export interface ContractTerminationCase {
  id: number;
  title: string;
  caseNumber?: string | null;
  canUpload: boolean;
}


export interface ContractInput extends DocumentSellerCreateSelection {
  /** Only the compact client-card editor uses the version-checked endpoint. */
  clientCardBaseline?: { status: ContractStatus; version: string };
  number: string;
  title?: string | null;
  date: string;
  startDate?: string | null;
  description?: string | null;
  billingMode: ContractBillingMode;
  status?: ContractStatus;
  isOpenEnded: boolean;
  amount?: number | null;
  validUntil?: string | null;
  terminationDate?: string | null;
  terminationReason?: string | null;
  terminationTerms?: string | null;
  terminationFinancialTerms?: string | null;
  cancelledAt?: string | null;
  cancelledReason?: string | null;
  clients: Array<{ clientId: number; comment?: string | null }>;
  legalEntities?: Array<{ legalEntityId: number; comment?: string | null }>;
  actIds?: number[];
  invoiceIds?: number[];
  paymentIds?: number[];
}

export interface ApprovedPaymentService {
  paymentId: number;
  revision: number;
  previousId: number | null;
  previousName: string;
  serviceId: number;
  name: string;
  decidedAt: string;
}

export interface Payment {
  serviceCorrection?: ApprovedPaymentService | null;
  remainderConfirmationToken?: string | null;
  id: number;
  date: string;
  plannedDate: string;
  amount: number;
  type: 'Income' | 'Expense';
  status: PaymentStatus;
  description: string;
  isPaid: boolean;
  paidDate?: string | null;
  lastPaymentDate?: string | null;
  notes: string;
  systemNotes: string;
  rescheduleCount: number;
  paidAmount: number;
  advanceReviewStatus?: PaymentAdvanceReviewStatus;
  advanceReviewReason?: string | null;
  advanceReviewedAt?: string | null;
  advanceReviewedByUserId?: number | null;
  advanceReviewedByUserName?: string | null;
  outstandingAmount: number;
  hasPartialPayment: boolean;
  delayDays?: number | null;
  createdAt: string;
  updatedAt?: string | null;
  auditCreatedByUserId?: number | null;
  auditCreatedByUserName?: string | null;
  auditUpdatedAt?: string | null;
  auditUpdatedByUserId?: number | null;
  auditUpdatedByUserName?: string | null;
  auditIsDeleted?: boolean;
  auditDeletedAt?: string | null;
  auditDeletedByUserId?: number | null;
  auditDeletedByUserName?: string | null;
  clientId?: number | null;
  legalEntityId?: number | null;
  legalEntityName?: string | null;
  legalEntityInn?: string | null;
  legalEntity?: LegalEntitySummary | null;
  expenseClientId?: number | null;
  expenseLegalEntityId?: number | null;
  expenseLegalEntityName?: string | null;
  expenseLegalEntityInn?: string | null;
  expenseLegalEntity?: LegalEntitySummary | null;
  contractId?: number | null;
  sellerCompanyId?: number | null;
  sellerBranchId?: number | null;
  documentKind?: DocumentKind;
  paymentOrderNumber?: string | null;
  paymentDocumentDate?: string | null;
  clientCaseId?: number | null;
  clientCaseTitle?: string | null;
  clientCaseReference?: string | null;
  counterpartyName?: string | null;
  contractorUserId?: number | null;
  contractorUserName?: string | null;
  dealTypeId?: number | null;
  incomeTypeId?: number | null;
  serviceId?: number | null;
  paymentSourceId?: number | null;
  paymentStatusId?: number | null;
  client?: Client | null;
  expenseClient?: Client | null;
  clientCase?: ClientCase | null;
  dealType?: DealType | null;
  incomeType?: IncomeType | null;
  service?: ServiceDictionaryItem | null;
  paymentSource?: PaymentSource | null;
  paymentStatusEntity?: PaymentStatusEntity;
  invoiceId?: number | null;
  account?: string | null;
  accountDate?: string | null;
  overpaymentHandling?: PaymentOverpaymentHandling | null;
  overpaymentTargetPaymentId?: number | null;
  overpaymentComment?: string | null;
}

export type PaymentPayload = Omit<
  Payment,
  | 'sellerCompanyId'
  | 'sellerBranchId'
  | 'remainderConfirmationToken'
  | 'id'
  | 'createdAt'
  | 'auditCreatedByUserId'
  | 'auditCreatedByUserName'
  | 'auditUpdatedAt'
  | 'auditUpdatedByUserId'
  | 'auditUpdatedByUserName'
  | 'auditIsDeleted'
  | 'auditDeletedAt'
  | 'auditDeletedByUserId'
  | 'auditDeletedByUserName'
  | 'client'
  | 'expenseClient'
  | 'clientCase'
  | 'dealType'
  | 'incomeType'
  | 'service'
  | 'paymentSource'
  | 'paymentStatusEntity'
  | 'outstandingAmount'
  | 'hasPartialPayment'
  | 'delayDays'
>;

export interface TransferPaymentRemainderResponse {
  payment: Payment;
  remainderPayment: Payment;
  createdRemainder: boolean;
}

export interface RollbackPaymentRemainderTransferResponse {
  payment: Payment;
  removedRemainderPaymentId: number;
}

export interface PartialPaymentRemainderCandidate {
  payment: Payment;
  originalAmount: number;
  paidAmount: number;
  remainderAmount: number;
  daysPastDue: number;
  suggestedRemainderDate: string;
  needsAmountConfirmation?: boolean;
  confirmationToken?: string;
}

export interface PaymentRemainderConfirmation {
  originalAmount: number;
  expectedAmount: number;
  expectedPaidAmount: number;
  confirmationToken: string;
}

export interface PartialPaymentRemainderCandidatesResponse {
  items: PartialPaymentRemainderCandidate[];
  total: number;
  page: number;
  pageSize: number;
  totalOriginalAmount: number;
  totalPaidAmount: number;
  totalRemainderAmount: number;
  includeFuture: boolean;
  checkedAt: string;
}

export interface PaymentAdvanceReviewDiagnosticItem {
  id: number;
  date: string;
  amount: number;
  paidAmount: number;
  advanceAmount: number;
  description: string;
  clientId?: number | null;
  legalEntityId?: number | null;
  counterpartyName?: string | null;
  clientCaseId?: number | null;
  contractId?: number | null;
  status: PaymentStatus;
  advanceReviewStatus: PaymentAdvanceReviewStatus;
  type: PaymentKind;
  isUnallocatedAdvanceCandidate: boolean;
  hasInvoiceLink: boolean;
  hasActLink: boolean;
  hasAccountNumber: boolean;
  hasUnallocatedAdvanceBalanceTransaction: boolean;
  unallocatedAdvanceBalanceAmount: number;
}

export interface PaymentAdvanceReviewDiagnosticsResponse {
  total: number;
  totalAmount: number;
  limit: number;
  query?: string | null;
  from?: string | null;
  to?: string | null;
  amount?: number | null;
  amountTolerance: number;
  items: PaymentAdvanceReviewDiagnosticItem[];
}

export interface InvoiceResponsible {
  id: number;
  fullName: string;
}

export interface InvoiceActLink {
  countsTowardInvoice?: boolean;
  originalActId?: number | null;
  id: number;
  invoiceLinkReadOnly?: boolean;
  number: string;
  title?: string | null;
  date: string;
  amount: number;
  creationMode?: ActCreationMode;
  status: ActStatus;
  workflowStatus?: ActWorkflowStatus;
  clientId?: number | null;
  clientName?: string | null;
  legalEntityId?: number | null;
  legalEntityName?: string | null;
  responsibleId?: number | null;
  responsibleName?: string | null;
  comment?: string | null;
  lineItems?: ActLineItem[];
}

export interface Invoice {
  id: number;
  invoiceEntityId?: number | null;
  number: string;
  date: string;
  dueDate?: string | null;
  amount: number;
  paidAmount?: number | null;
  outstandingAmount?: number | null;
  accrualReversal?: InvoiceAccrualReversal | null;
  terminationBasisActId?: number | null;
  hasTerminationReplacementSchedule?: boolean;
  type: 'Income' | 'Expense';
  status: PaymentStatus;
  workflowStatus?: InvoiceWorkflowStatus;
  sentForSigningAt?: string | null;
  signedAt?: string | null;
  cancelledAt?: string | null;
  cancelledByUserId?: number | null;
  cancelledReason?: string | null;
  isPaid: boolean;
  paidDate?: string | null;
  clientId?: number | null;
  legalEntityId?: number | null;
  legalEntityName?: string | null;
  legalEntityInn?: string | null;
  expenseClientId?: number | null;
  expenseLegalEntityId?: number | null;
  expenseLegalEntityName?: string | null;
  expenseLegalEntityInn?: string | null;
  contractId?: number | null;
  /** Выбранная собственная компания-продавец; пусто — компания по умолчанию. */
  sellerCompanyId?: number | null;
  sellerBranchId?: number | null;
  /** Реквизиты продавца зафиксированы при выдаче документа и больше не меняются. */
  sellerFrozen?: boolean;
  sellerSnapshotPolicy?: 'first-file' | 'on-create' | null;
  sellerSnapshotInfo?: DocumentSellerSnapshotInfo | null;
  documentKind?: DocumentKind;
  clientName?: string | null;
  clientCompany?: string | null;
  clientStatusId?: number | null;
  clientStatus?: ClientStatus | null;
  expenseClientName?: string | null;
  expenseClientCompany?: string | null;
  expenseClientStatusId?: number | null;
  expenseClientStatus?: ClientStatus | null;
  clientCaseId?: number | null;
  clientCaseTitle?: string | null;
  clientCaseIds?: number[];
  billingTaskIds?: number[];
  clientCases?: InvoiceClientCaseLink[];
  clientCaseReference?: string | null;
  description?: string | null;
  isNotForAccounting?: boolean | null;
  actReference?: string | null;
  actId?: number | null;
  actNumber?: string | null;
  actTitle?: string | null;
  actStatus?: ActStatus | null;
  actWorkflowStatus?: ActWorkflowStatus | null;
  actIds?: number[];
  acts?: InvoiceActLink[];
  responsibleId?: number | null;
  responsibleName?: string | null;
  responsibles?: InvoiceResponsible[];
  counterpartyInn?: string | null;
  counterpartyName?: string | null;
  serviceId?: number | null;
  serviceName?: string | null;
  paymentStatusName?: string | null;
  lineItems?: InvoiceLineItem[];
  responsibleIds?: number[];
  createdAt: string;
  auditCreatedByUserId?: number | null;
  auditCreatedByUserName?: string | null;
  auditUpdatedAt?: string | null;
  billingReconciliationUpdatedAt?: string | null;
  auditUpdatedByUserId?: number | null;
  auditUpdatedByUserName?: string | null;
  auditIsDeleted?: boolean;
  auditDeletedAt?: string | null;
  auditDeletedByUserId?: number | null;
  auditDeletedByUserName?: string | null;
}

export interface InvoiceAccrualReversal {
  id: string;
  effectiveDate: string;
  adjustment: number;
  accruedBefore: number;
  adjustedAccrual: number;
}

export interface InvoiceLineItem {
  id?: number | null;
  sortOrder?: number | null;
  sourceKey?: string | null;
  serviceId?: number | null;
  name: string;
  quantity: number;
  unit: string;
  price: number;
  vatRate?: string | null;
}

export interface InvoiceInput extends DocumentSellerCreateSelection {
  clientRequestId?: string;
  creationCredit?: { requestId: string; sellerCompanyId: number; amount: number };
  number: string;
  date: string;
  dueDate?: string | null;
  amount: number;
  type: 'Income' | 'Expense';
  status: PaymentStatus;
  workflowStatus?: InvoiceWorkflowStatus;
  clientId?: number | null;
  legalEntityId?: number | null;
  expenseClientId?: number | null;
  expenseLegalEntityId?: number | null;
  contractId?: number | null;
  clientCaseId?: number | null;
  clientCaseIds?: number[];
  billingTaskIds?: number[];
  clientCaseReference?: string | null;
  description?: string | null;
  isNotForAccounting?: boolean | null;
  actReference?: string | null;
  actId?: number | null;
  actIds?: number[];
  counterpartyName?: string | null;
  serviceId?: number | null;
  paymentSourceId?: number | null;
  incomeTypeId?: number | null;
  dealTypeId?: number | null;
  paymentStatusEntityId?: number | null;
  paidDate?: string | null;
  lineItems?: InvoiceLineItem[];
  responsibleIds?: number[];
  replaceInstallmentPlan?: boolean;
  expectedInstallmentPayments?: Array<Pick<Payment, 'id' | 'date' | 'plannedDate' | 'amount' | 'paidAmount' | 'isPaid' | 'status' | 'paidDate' | 'lastPaymentDate'>>;
  installmentPlan?: InstallmentPlanInput | null;
  actionReason?: string | null;
}

export interface InvoiceCreationCreditQuote {
  clientId?: number | null;
  legalEntityId?: number | null;
  sellerCompanyId?: number | null;
  balance: number;
}

export type ClientRole = 'counterparty' | 'expenseClient';
export type InvoiceClientRole = ClientRole;

export interface InvoiceSummaryBucket {
  amount: number;
  count: number;
}

export interface InvoiceSummary {
  total: InvoiceSummaryBucket;
  pending: InvoiceSummaryBucket;
  paid: InvoiceSummaryBucket;
  overdue: InvoiceSummaryBucket;
  overdueAging?: {
    day0To10: number;
    day11To30: number;
    day31To60: number;
    day61To90: number;
    day91Plus: number;
    total: number;
  };
}

export interface AccountsSummaryBucket {
  amount: number;
  count: number;
}

export interface AccountsSummary {
  total: AccountsSummaryBucket;
  pending: AccountsSummaryBucket;
  paid: AccountsSummaryBucket;
  overdue: AccountsSummaryBucket;
  cancelled: AccountsSummaryBucket;
}

export interface PayablesDueBucket {
  key: string;
  label: string;
  amount: number;
  count: number;
}

export interface PayablesSupplierGroup {
  supplierId?: number | null;
  supplierName: string;
  totalOutstanding: number;
  overdueOutstanding: number;
  nearestDueDate?: string | null;
  paymentCount: number;
  caseCount: number;
}

export interface PayablesDashboard {
  totalOutstanding: number;
  overdueOutstanding: number;
  upcomingOutstanding: number;
  supplierCount: number;
  paymentCount: number;
  dueBuckets: PayablesDueBucket[];
  suppliers: PayablesSupplierGroup[];
}

export interface AccountRegistryRow {
  groupKey: string;
  accountNumber: string;
  invoice?: Invoice | null;
  payments: Payment[];
  acts: Act[];
  totalAmount: number;
  dueDate?: string | null;
  paidDate?: string | null;
  status: 'created' | 'paid' | 'partial' | 'overdue' | 'cancelled';
  type: 'Income' | 'Expense';
  isOverdue: boolean;
}

export type AccountSuggestion = {
  account: string;
  accountDate: string | null;
};

export interface ClientStats {
  clientId: number;
  clientName: string;
  totalIncome: number;
  totalExpenses: number;
  netAmount: number;
  totalPayments: number;
  paidPayments: number;
  pendingPayments: number;
  overduePayments: number;
  lastPaymentDate?: string;
  outstandingIncome: number;
  outstandingExpenses: number;
  outstandingTotal: number;
  recentPayments: Payment[];
}

export interface ClientCaseFinanceSummary {
  caseId: number;
  hasCompletePaymentVisibility?: boolean;
  clientId?: number | null;
  clientName?: string | null;
  caseTitle?: string | null;
  caseStatus?: string | null;
  caseCreatedAt?: string | null;
  incomeTotal: number;
  incomePaid: number;
  incomeOutstanding: number;
  incomeCount: number;
  expenseTotal: number;
  expensePaid: number;
  expenseOutstanding: number;
  expenseCount: number;
  plannedMargin: number;
  paidMargin: number;
  outstandingBalance: number;
}

export interface ClientCaseExpenseDetail {
  paymentId: number;
  invoiceId?: number | null;
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  paymentDate: string;
  plannedDate: string;
  supplierId?: number | null;
  supplierName?: string | null;
  expenseClientId?: number | null;
  expenseClientName?: string | null;
  caseId: number;
  caseTitle?: string | null;
  lineItemId?: number | null;
  lineItemName?: string | null;
  serviceId?: number | null;
  serviceName?: string | null;
  quantity?: number | null;
  unit?: string | null;
  price?: number | null;
  amount: number;
  paidAmount: number;
  outstandingAmount: number;
  status: PaymentStatus;
  paymentOrderNumber?: string | null;
  paymentDocumentDate?: string | null;
  description?: string | null;
}

export interface MonthlyStats {
  isPartial?: boolean;
  income: number;
  expense: number;
  profit: number;
  completionRate: number;
  counts: {
    completed: number;
    pending: number;
    overdue: number;
    total: number;
  };
  completedAmount?: number;
  pendingAmount?: number;
  overdueAmount?: number;
}

export interface InstallmentRequest {
  total: number;
  downPayment: number;
  annualRate: number;
  months: number;
  startDate: string;
  roundingMode?: 'none' | 'down' | 'up';
  roundingStep?: number | null;
}

export type InstallmentRoundingMode = 'none' | 'down' | 'up';

export interface InstallmentResponse {
  overpay: number;
  toPay: number;
  items: InstallmentItem[];
  loanAmount?: number;
  baseMonthlyPayment?: number;
  roundedMonthlyPayment?: number | null;
  roundingMode?: 'none' | 'down' | 'up';
  roundingStep?: number | null;
}

export interface InstallmentItem {
  date: string;
  principal: number;
  interest: number;
  payment: number;
  balance: number;
}

export interface InstallmentPlanItemInput {
  sequence: number;
  date: string;
  principal: number;
  interest: number;
  payment: number;
  balance: number;
}

export interface InstallmentPlanInput {
  isManual?: boolean;
  total: number;
  downPayment: number;
  annualRate: number;
  months: number;
  startDate: string;
  roundingMode?: InstallmentRoundingMode;
  roundingStep?: number | null;
  toPay: number;
  overpay: number;
  loanAmount?: number | null;
  baseMonthlyPayment?: number | null;
  roundedMonthlyPayment?: number | null;
  items: InstallmentPlanItemInput[];
}

export type SummaryStatus = 'Pending' | 'Completed' | 'Overdue' | 'Processing';

export type PeriodKey =
  | 'today'
  | 'yesterday'
  | 'last-7d'
  | 'last-30d'
  | 'this-week'
  | 'last-week'
  | 'this-month'
  | 'last-month'
  | 'previous-month'
  | 'this-quarter'
  | 'last-quarter'
  | 'qtd'
  | 'this-year'
  | 'ytd';

export type SummaryBucket = {
  hasInvoicePaymentMismatch?: boolean;
  totalAmount: number;
  totalCount: number;
  collectedAmount: number;
  completedAmount: number;
  completedCount: number;
  pendingAmount: number;
  pendingCount: number;
  overdueAmount: number;
  overdueCount: number;
  remainingAmount: number;
};

export type SummaryStats = {
  isPartial?: boolean;
  from: string;
  to: string;
  clientId?: number;
  caseId?: number;
  income: SummaryBucket;
  expense: SummaryBucket;
  netCompleted: number;
  netCollected: number;
  netTotal: number;
  netRemaining: number;
};

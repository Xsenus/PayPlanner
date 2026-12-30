import subprocess,json,sys,datetime,hashlib,pathlib,os,re
from collections import Counter
EXPECTED_MIGRATION=None
PAYMENT_ATTEMPT_MIGRATION='20261027005432_AddPaymentCreateAttempts'
PAYMENT_ATTEMPT_DELTA_SHA256='e9a204366b5fd6df332dec56e96ca98c2f6b31778197c36c7547c9223f6e4da7'
CHAT_HISTORY_MIGRATION='20261027014154_AddPersonalChatHistory'
PAYMENT_AND_HISTORY_MIGRATIONS=PAYMENT_ATTEMPT_MIGRATION+'+'+CHAT_HISTORY_MIGRATION
PAYMENT_AND_HISTORY_DELTA_SHA256='1d53d5c0f92ce1c36fa84d49d0f257328ec7b30d8310db3d5af7b8ff310c2327'
CANDIDATE_REVIEW_SHA256='b658e5982d94b6631ea1898a2ce8465651910324fe1c06a2c1a0fb81d7f81c4f'
ACT_ANNUAL_MIGRATION='20261111140010_AddActAnnualNumberingPostgreSql'
ACT_ANNUAL_REVIEW_SHA256='9178f693eb92ce8cd66a6825e12f32efbfc2c8ac876a24ed56c890ec9dcce918'
UNIFIED_FIRST_MIGRATION='20261130180407_AddContractTerminationProcessesPostgreSql'
UNIFIED_REVIEW_SHA256='7c59cd1631149441035d240fc2f50a6b928e99052100c6e07f064adfc0f0e3bc'
ANDREY_REVIEW_SHA256='53a0947304176aebb049b8b87f200d5425635a4a435357d246747c3ca9c097a8'
ANDREY_LAST_MIGRATION='20261203153001_AddTaskObserverSubscriptionsPostgres'
ANDREY_POSTGRES18_DELTA_SHA256='f9a33d0fc8e7036e86420a6f7342d21620581d9d3e642044db559c81725461c7'
ANDREY_INSTALLED_REVISION='0ebcb3ca06ef55dcc81df6cf7d9b1d8701c15c60'
CASE_WORKFLOW_REVISION='dd15272c5011c3febeccaefe231ec457a24df665'
CASE_WORKFLOW_REVIEW_SHA256='70b67460b9d9e785eb3742a4b557b7b1ec9e57c9b1089d74c1e3a3ae4fe3fd48'
CASE_WORKFLOW_MIGRATIONS='+'.join([
 '20261202093137_AddSignatureSnapshotAttemptIndexPostgreSql',
 '20261202173010_AddTaskDeletionSmsIntentsPostgreSql',
 '20261202174510_AddCaseYandexFolderBindingsPostgreSql',
 '20261212024300_AddManualCaseJournalsPostgreSql',
 '20261212093228_AddTerminationRefundDetailsRequestsPostgreSql',
 '20261212095432_AddChatMessageCaseAtPublicationPostgreSql'])
CASE_INSTALLED_REVISION='5d1520e802ff5c02b0b249ef342e82a0898b16ab'
AUDIT_INSTALLED_REVISION='2546aa67f6f753a2791671e18f4215ec66c136b9'
CRM_INSTALLED_REVISION='1d22c130013436b8f493225ddc7b2b9ee2b20ae0'
SECURITY_CENTER_REVISION='1ae00787b782f1faea18164f26f0f9b5c02a1396'
CORRECTION_MIGRATIONS='+'.join([
 '20261226111501_AddPaymentContractCorrectionsPostgreSql',
 '20261226133001_AddInvoiceServiceChangesPostgreSql',
 '20261227010001_AddPaymentServiceCorrectionsPostgreSql',
])
CORRECTION_TABLES=('InvoiceServiceChanges','PaymentContractCorrections','PaymentServiceCorrections')
CORRECTION_BASELINE_SHA256='ec77992f2b5a8777b78e276b8b2d3ca6f4cf4d14d5e2a05188c0e6086904a940'
CORRECTION_REVIEW_SHA256='c1d718ccf3b650f1221f7b3494049efa249aa6726dd44609628261342908feae'
SECURITY_CENTER_MIGRATION='20261214080905_AddSecurityCenterPostgreSql'
SECURITY_CENTER_INSTALLED_BASELINE_SHA256='0194b7e681791764e8b2a7a07cb77fae00b2b744536a8a8e73d2978db77f6b07'
SECURITY_CENTER_BASELINE_SHA256='f2591daae95a67c6de5d2b5d3d9483eba80bf1e1b717fc9ab0945dee083487cb'
SECURITY_CENTER_REVIEW_SHA256='4e9f0186b254a39051bee9b4cdc01fa4bba8ee0679c6d80314a8558c1c837e1e'
SECURITY_CENTER_TABLES=('SecurityChallenges','SecurityDevices','SecurityEvents','SecurityPolicies',
                       'SecurityPreferences','SecuritySessions','SecurityTotps')
SECURITY_CENTER_COLUMN=('ObjectAuditEvents','SessionId')
SECURITY_INSTALLED_REVISION='4d1517ac6c222fa121ab6aefff6bea4039117a27'
INVOICE_INSTALLED_REVISION='96399d57a600b6690ddbe2ef54e0bb2ed8722d07'
POSTAL_INSTALLED_REVISION='9dcae78b33ba42ff447b2120e5ce8f6e94c4f577'
POSTAL_PAUSE_INSTALLED_REVISION='785fb75c08b60bbc8c180c2e3bc95abc6b6c3b50'
TEST_SPEED_INSTALLED_REVISION='88100587115ffd2363fab2105cb5df2a3912475f'
INVOICE_VIEW_INSTALLED_REVISION='57bb12270800d22ac0d320d35a80355ffe747a39'
BACKEND_SPEED_INSTALLED_REVISION='fe10d3cedd3218a11d83266ac74e9a9d7965b13a'
DEPLOY_SPEED_INSTALLED_REVISION='046ee33af6f8dd8747dd92be09eb78f5b8296f63'
VITE_INSTALLED_REVISION='9b91fa9eed15e0174bf786f4ac40f7069bcb843a'
HEARING_INSTALLED_REVISION='402f8904d00d336af7fcfc545cd47f4b39928413'
COURT_INSTALLED_REVISION='6c4e3c7c8c971ee34d7acaaeb66d91781e0cde65'
DEADLINE_INSTALLED_REVISION='3b734bdee63494ad5529dd1c253220ca0effd6af'
RESULT_APPROVAL_INSTALLED_REVISION='f0a996a5b2e683998ca6f358fd0fa63ff7209d41'
RECOVERY_INSTALLED_REVISION='f337f41e23368ac423eadbe6d196bfcc183748cb'
CONFIGURATION_INSTALLED_REVISION='169662a38ed735e0ba558228165a4453b68e199b'
COURT_CALENDAR_INSTALLED_REVISION='738954ecf0baa2a78277e3680e1a4716668ceb75'
CALENDAR_FILTER_INSTALLED_REVISION='e9fbf827844451d0f3cbafc27d3f4e59ee1ad080'
CALENDAR_CHAT_INSTALLED_REVISION='bb0d3ee40d888e0275d4d22f1d819fb8dda4d05d'
CONTRACTS_COURT_INSTALLED_REVISION='6917f53b1bb7dfaf4c37f5022e500215901ef5ac'
COURT_AUTOMATION_INSTALLED_REVISION='fc809afec7489199ee8e3551732490f2bfe73b1e'
SCHEDULE_INVOICE_INSTALLED_REVISION='1bf2edb90dce31347de9197b9aac94444fb44c55'
COURT_ASSIGNMENT_INSTALLED_REVISION='aa866289fec50ce9f36d1bcf1a4dcdb4428ce98d'
CORRECTIONS_INSTALLED_REVISION='2fe009004d292d253496d43e5c26f4a1fcf4e51e'
PAYMENT_CASE_INSTALLED_REVISION='bc3cd01c42f7faad04bc706b9f3bdae9d46ef48c'
WORKFLOWS_INSTALLED_REVISION='f16aa96a8678ccfd26d3eb32d73b892d08f4aaa3'
TASK_LINKS_INSTALLED_REVISION='b752d13b82250e4b239ed9b6725599c66b047b45'
CONTRACT_REVIEW_INSTALLED_REVISION='37e99e9e806e6552cd51e7d9e8f6d6b7c7a6ca28'
TERMINATION_CLIENT_INSTALLED_REVISION='b0a59b1017783ef6d1c476d269104786f44c1afd'
MAX_TASK_ALERTS_INSTALLED_REVISION='434d1b80e5c791fdbf1fd789387ec670185081d6'
CALENDAR_SCOPE_INSTALLED_REVISION='983558e1268d6ef7f2847816ef6f9b9c419f8f7a'
CALENDAR_TOTALS_INSTALLED_REVISION='031ef6ea338655068d6154f867de41a10c3f0025'
CASE_FINANCE_INSTALLED_REVISION='2d880c7316cbb1d9f0a9f3ffde5c1473a13ad282'
ACT_TITLE_INSTALLED_REVISION='4a61a7964925af997a764ebe4e2bb1d1b8afe981'
INVOICE_RECEIPTS_MIGRATION='20261227130010_AddInvoiceCreateReceiptsPostgreSql'
INVOICE_RECEIPTS_BASELINE_SHA256='57654d29d46b7e0400a483f4cb40d72d85bea0dae89076aa15e55754ab127bd1'
INVOICE_RECEIPTS_REVIEW_SHA256='98b7c1b4554e7d1d49ee3783e039b4462ef57c4eb3b711768ae11565ef437f47'
TASK_LINKS_REQUIRED_RELEASES={
 '2026-12-27-case-finance-pages':'1.14.1003',
 '2026-12-27-case-finance-filters':'1.14.1004',
 '2026-12-27-case-finance-registry':'1.14.1005',
 '2026-12-27-case-finance-workbook':'1.14.1006',
 '2026-12-28-payplanner-task-links-and-service-acts':'1.14.1007',
}
CORRECTIONS_PROFILE=frozenset((CORRECTIONS_INSTALLED_REVISION,PAYMENT_CASE_INSTALLED_REVISION,WORKFLOWS_INSTALLED_REVISION,TASK_LINKS_INSTALLED_REVISION,CONTRACT_REVIEW_INSTALLED_REVISION,TERMINATION_CLIENT_INSTALLED_REVISION,MAX_TASK_ALERTS_INSTALLED_REVISION,CALENDAR_SCOPE_INSTALLED_REVISION,CALENDAR_TOTALS_INSTALLED_REVISION,CASE_FINANCE_INSTALLED_REVISION,ACT_TITLE_INSTALLED_REVISION))
CORRECTIONS_INSTALLED_SCHEMA_SHA256='94b5ee92a083e4dc6c29f3dbfaaf2929f0379008ecaa4215752b30fb1f32e883'
SECURITY_SCHEMA_REVISIONS=frozenset((SECURITY_INSTALLED_REVISION,INVOICE_INSTALLED_REVISION,POSTAL_INSTALLED_REVISION,POSTAL_PAUSE_INSTALLED_REVISION,TEST_SPEED_INSTALLED_REVISION,INVOICE_VIEW_INSTALLED_REVISION,BACKEND_SPEED_INSTALLED_REVISION,DEPLOY_SPEED_INSTALLED_REVISION,VITE_INSTALLED_REVISION,HEARING_INSTALLED_REVISION,COURT_INSTALLED_REVISION,DEADLINE_INSTALLED_REVISION,RESULT_APPROVAL_INSTALLED_REVISION,RECOVERY_INSTALLED_REVISION,CONFIGURATION_INSTALLED_REVISION,COURT_CALENDAR_INSTALLED_REVISION,CALENDAR_FILTER_INSTALLED_REVISION,CALENDAR_CHAT_INSTALLED_REVISION,CONTRACTS_COURT_INSTALLED_REVISION,COURT_AUTOMATION_INSTALLED_REVISION,SCHEDULE_INVOICE_INSTALLED_REVISION,COURT_ASSIGNMENT_INSTALLED_REVISION,*CORRECTIONS_PROFILE))
SECURITY_INSTALLED_SCHEMA_SHA256='78c72251f2f996f6804f22deb76a8495594737265719561729696de54425cd79'
CASE_SCHEMA_REVISIONS=frozenset((CASE_INSTALLED_REVISION,AUDIT_INSTALLED_REVISION,CRM_INSTALLED_REVISION,SECURITY_CENTER_REVISION,*SECURITY_SCHEMA_REVISIONS))
CASE_INSTALLED_SCHEMA_SHA256='520a82424a8e82a855b26eacd21aba8ad4318f1866fb62d4e3e7c565340eaa32'
ANDREY_INSTALLED_BASELINE_SHA256={
 ACT_TITLE_INSTALLED_REVISION:INVOICE_RECEIPTS_BASELINE_SHA256,
 POSTAL_PAUSE_INSTALLED_REVISION:'117c522751bc8e99d1c26cb6772da28a0d23cfc7484985059e6cdfcd2c514c55',
 TEST_SPEED_INSTALLED_REVISION:'8896da61615a97ac89e90bc7ca9333a4f85b0b6587b741718a5aa87eb8f1690f',
 INVOICE_VIEW_INSTALLED_REVISION:'a5043f0206913f11c880dae97670fb1a2610b31118f212e291daa2d275279359',
 BACKEND_SPEED_INSTALLED_REVISION:'801e638be1d5330f7742983c85061925d46d10f9f8bfee26c2ef88c79b1b7cab',
 DEPLOY_SPEED_INSTALLED_REVISION:'6e194ec7bbde8a70de378a8cb833500cf370287d95a9389c4d475080f3d27398',
 VITE_INSTALLED_REVISION:'61e85b1f10147b6a5508f687ff05f87ff84fd9e1fa91a1fa289e160b2c6cadff',
 HEARING_INSTALLED_REVISION:'4b0f1a726d3de25f4067ae59409d0f8a35abf710660e5e03f60086d8f61f4712',
 COURT_INSTALLED_REVISION:'d1b681b5683365490a300f6291e85062b815efd656472ced0cc1abf4b5628eb3',
 DEADLINE_INSTALLED_REVISION:'4c904b98a20f066727f1e6917af4a01a4afac6795566b92a78db26be2c0ee769',
 RESULT_APPROVAL_INSTALLED_REVISION:'5004244882f481122fb6ccd7680a7de9784343dd9942df6080f1ba74f42d7d72',
 RECOVERY_INSTALLED_REVISION:'e64deaa3b51412019157e6ff6d70e4d61eaedcc38eb7acf88b86f7f82113ccb1',
 CONFIGURATION_INSTALLED_REVISION:'cc573da98a8af20632278767802a05084d0a26d677f242e3feb927cb51feb12a',
 COURT_CALENDAR_INSTALLED_REVISION:'4d2a400daa1608e2f16c589c9788285b6366056ef318039fe7ea8c349b96c962',
 CALENDAR_FILTER_INSTALLED_REVISION:'6fb04e50a13ebc442a8bd494f7ba165a4dac3ffafcfd5c333fb8b253b436b36e',
 CALENDAR_CHAT_INSTALLED_REVISION:'ac4668595b2d6cea3f4d9d51518ed7f9003c7bc77a95bf4a537c8c47396bcf54',
 CONTRACTS_COURT_INSTALLED_REVISION:'bcd9261052da40456699cb2ca746bfa0223c861adbbaed0f1f5f00af2a463161',
 COURT_AUTOMATION_INSTALLED_REVISION:'cf31d10e87904d425882b183b2b23e46ebc418f5f495fa87de8887501c4788a8',
 SCHEDULE_INVOICE_INSTALLED_REVISION:'81b92fca10835a1f7c37db7b2ef6ea42ff2e90b33e64857ad237cddb0b7e694c',
 COURT_ASSIGNMENT_INSTALLED_REVISION:'f0a3d6702192e1478245a6f2c4409d10a35bb571f1a9ce3a2e9620f01c729f18',
 CORRECTIONS_INSTALLED_REVISION:'c0893a1aac63a5bd787b1105d4939017184a5a6992506f6042623cea85f2551c',
 PAYMENT_CASE_INSTALLED_REVISION:'7d7105c42f7c41490ea95dce081647005cb661acf2d68f7571dbcf3ca151ff76',
 WORKFLOWS_INSTALLED_REVISION:'a4c3118850e78e0c2255564970dc2269c75cb244c598d07cbbe50ed7e2609e7c',
 TASK_LINKS_INSTALLED_REVISION:'f39e71d5afcc2f7e4f500ecb13c79c2121a38eb9c7c063d2139c8f22a70c654f',
 CONTRACT_REVIEW_INSTALLED_REVISION:'06a9b1d057b280fd22401373cede1efcc69fd2b07bde3a0f5e241d5d44fbd3dc',
 TERMINATION_CLIENT_INSTALLED_REVISION:'7af37922a7ab05f81ce50cf46ddfd2f1d52dfd24f7212fbfefc5006669b16217',
 MAX_TASK_ALERTS_INSTALLED_REVISION:'546e476d3a1ae832a381aa288750df2eeda2223b6b8c7764b9bb5b71d624cbf0',
 CALENDAR_SCOPE_INSTALLED_REVISION:'60792d67e988261278cde8fbb7c6fa1fe7b61dda297aee8558ccb23007827655',
 CALENDAR_TOTALS_INSTALLED_REVISION:'ace2ab24bf49af6766b9ba3bfeb93854ece0d681a975abf6e11f50cc04c97a72',
 CASE_FINANCE_INSTALLED_REVISION:'100e640896f0d695a8503c3ba1bb62d32e5f1b54938a36beda8eb974251b853d',
 POSTAL_INSTALLED_REVISION:'9640cacab4df572218a8af7d16da5bddc8647fdf61324803536d6feefc40e075',
 INVOICE_INSTALLED_REVISION:'8b40065a039ec6e6189bb03554d8776a4bda918e376d14c55648a03df5b37926',
 SECURITY_INSTALLED_REVISION:'6d73c65075e20544f0784fc87f04d858a81ee2a8bb5762d1ace2ee389bb24205',
 CASE_INSTALLED_REVISION:'565393b799a8b2700e247b420e641d0632d6afb57625fa8634d48ec0c20e2cf1',
 AUDIT_INSTALLED_REVISION:'bb7055e646b371e63cd78aad3f8c9cad9624f04f8ce6bca12f14be44636453c4',
 CRM_INSTALLED_REVISION:'a732429e24bfcd82bbfaa0f57b83fcf63bffe69cb4fe334f706a3d40527e9664',
 ANDREY_INSTALLED_REVISION:'86f9fa9d19c39a372a45a608fe1ed8493189b95e5adccf0d1d4742c5536d3c0d',
 'cb0acfda16708b0077b5d7bb0b0ab3dbe3f4dc66':'a5175e1b0ead3e9b829fc66a1055a3516d4a2840acae583cc244af40e13a9c2e',
 '05708a5eb775dbfef27f6a3654b47e822bae0792':'74d5610cbf19ca733f571b0be4ec5c9bfc673931c434dcadd2bd83665f334f64',
 '6ed290fc0bb5e6ab98a8b09caaa41bee0f56f58c':'f51a7b98b820c6fb3c8b327d70ca7e7bcabeae9fe9b70cd356d74427131e2e97',
 'b1861a89252e4d9fb0826315cea4b9ba4c0ecaf0':'f4ad38ccb06e242523786f69a0c742ac5e8803572d0d8293e80953bc320cfd4c',
 '794d3cd30f3a598ed5fd08b5663b19e14a8f39dd':'ada1ca921e0152012df4d7811ddd5aff95d44d27ec9c76b33059e1ac3cb73585',
 '36e1e3ef543f0794cd9eafb7a65efb2d39aa9492':'e215b2b3a5786b1e0df285185def5b8b17fdcb5c7d31960e680a8fe982ccc5f8',
 'dd15272c5011c3febeccaefe231ec457a24df665':'7f5b3c29e322924b52af40f964b7f40481117ad1f57584a601cbdcf5a87efaae',
}
ANDREY_INSTALLED_SCHEMA_SHA256='96f9898d796d9b2d58be0b22d60a86a31817cff168bbd458f5525e40dabd6b66'
BASELINE_KEYS=('expectedProtectedTables','minimumRemainingBytes','policy','previousRevision',
 'expectedPreviousApiSha256','expectedPreviousMigrationsSha256','expectedMigration',
 'expectedAddedProtectedTables','expectedBaselineMigrations','expectedBaselineMigrationRows',
 'expectedBaselineMigrationIdsSha256','expectedReleaseCatalogSha256','expectedReleaseSeeds')
ANDREY_EXTRA_TABLES=['NotificationDeliveries','TaskJournalItems','TaskJournalParticipants','TaskStatusNotificationOutboxes','UserNotifications']
UNIFIED_EXISTING_TABLES=['ClientBalanceTransactions','MaxOutboxMessages']
ACT_ANNUAL_NEW_TABLES=['ActAnnualNumberCounters','ActCreateReceipts']
CHAT_TABLES=['InternalChatAttachments','InternalChatMembers','InternalChatMentions','InternalChatMessages','InternalChatReactions','InternalChatThreads']
POLICY_TABLES=['Acts','Contracts','Payments']
POLICY_COLUMN='SellerSnapshotPolicy'
SUPPLEMENTAL_TABLES=['CashInventories','CashOrders','SalesRequests','CourtDocumentSources']
CANDIDATE_NEW_TABLES=['BalanceApplicationReceipts','CompanyBankAccountBindings','PaymentCreateAttempts','PaymentOverdueNotificationOutboxes','TaskStatusNotificationOutboxes','TaskTimeCorrections','TaskTimeEntries','CaseCourtNotificationOutboxes']
CANDIDATE_LINKED_TABLES=['TaskStatusNotificationOutboxes','TaskTimeEntries']
CANDIDATE_DEFAULTS={
 'CourtDocumentSources':({'AcceptedControlsJson'},'"AcceptedControlsJson" IS NOT NULL'),
 'Payments':({'OverdueNotificationToken'},'"OverdueNotificationToken" IS NOT NULL'),
 'CashInventories':({'CompanyId','MoneyAccountId'},'"CompanyId" IS NOT NULL OR "MoneyAccountId" IS NOT NULL'),
 'CashOrders':({'CompanyId','MoneyAccountId'},'"CompanyId" IS NOT NULL OR "MoneyAccountId" IS NOT NULL'),
 'SalesRequests':({'ServiceInvoiceId','ServiceInvoiceAllocationAmount'},'"ServiceInvoiceId" IS NOT NULL OR "ServiceInvoiceAllocationAmount" IS NOT NULL'),
 'TaskJournalDeadlineChangeRequests':({'ReviewerDispatchAttempts','ReviewerDispatchLeaseToken','ReviewerDispatchLeaseUntil','ReviewerDispatchPending'},'"ReviewerDispatchAttempts"<>0 OR "ReviewerDispatchLeaseToken" IS NOT NULL OR "ReviewerDispatchLeaseUntil" IS NOT NULL OR "ReviewerDispatchPending"'),
 'TaskJournalItems':({'StatusTransitionToken'},'"StatusTransitionToken"<>\'\''),
}

def need(ok,message):
 if not ok:raise AssertionError(message)

def require_clean_controls(controls):
 # Only known counter names and validated counts may appear in the deployment log.
 failures=[]
 for key in ('legacyActive','pendingContractor','invalidIndexes','invalidConstraints'):
  count=controls.get(key)
  need(type(count) is int and count>=0,'Invalid database counter '+key)
  if count:failures.append(f'{key}={count}')
 need(not failures,'Unsafe database controls: '+', '.join(failures))

def digest(path):
 with pathlib.Path(path).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()

def read_json(path):
 p=pathlib.Path(path);need(p.is_file() and not p.is_symlink(),'Missing/redirected immutable proof')
 return json.loads(p.read_text(encoding='utf-8'))

def reviewed_candidate():
 path=pathlib.Path(__file__).with_name('deploy-roadmap-candidate-review.json')
 review=read_json(path)
 # Pin parsed contents; Git/Windows newline conversion must not change approval.
 need(hashlib.sha256(canonical(review).encode()).hexdigest()==CANDIDATE_REVIEW_SHA256,'Reviewed candidate admission changed')
 need(review['schemaVersion']==1 and len(review['migrationIds'])==18 and len(set(review['migrationIds']))==18,'Exact reviewed candidate migration set required')
 return review

def reviewed_act_annual():
 path=pathlib.Path(__file__).with_name('deploy-act-annual-review.json')
 review=read_json(path)
 need(hashlib.sha256(canonical(review).encode()).hexdigest()==ACT_ANNUAL_REVIEW_SHA256,'Reviewed annual-act admission changed')
 need(review['schemaVersion']==1 and review['migrationIds']==[ACT_ANNUAL_MIGRATION],'Exact reviewed annual-act migration required')
 return review

def is_unified_migration_list(value):
 return value in (CASE_WORKFLOW_MIGRATIONS,SECURITY_CENTER_MIGRATION,CORRECTION_MIGRATIONS,INVOICE_RECEIPTS_MIGRATION) or (isinstance(value,str) and value.startswith(UNIFIED_FIRST_MIGRATION+'+'))

def is_andrey_review(value):
 return isinstance(value,str) and value.endswith('+'+ANDREY_LAST_MIGRATION)

def reviewed_unified(value=None):
 andrey=is_andrey_review(value)
 workflow=value==CASE_WORKFLOW_MIGRATIONS
 receipts=value==INVOICE_RECEIPTS_MIGRATION
 corrections=value==CORRECTION_MIGRATIONS
 security=value==SECURITY_CENTER_MIGRATION
 if security:
  need(re.fullmatch('[0-9a-f]{64}',SECURITY_CENTER_REVIEW_SHA256),'Security center qualification not approved')
 profile='invoice-receipts' if receipts else 'corrections' if corrections else 'security-center' if security else 'case-workflow' if workflow else 'andrey' if andrey else 'unified'
 review=read_json(pathlib.Path(__file__).with_name(f'deploy-{profile}-review.json'))
 pinned=(INVOICE_RECEIPTS_REVIEW_SHA256 if receipts else CORRECTION_REVIEW_SHA256 if corrections else SECURITY_CENTER_REVIEW_SHA256 if security else CASE_WORKFLOW_REVIEW_SHA256 if workflow
         else ANDREY_REVIEW_SHA256 if andrey else UNIFIED_REVIEW_SHA256)
 need(hashlib.sha256(canonical(review).encode()).hexdigest()==pinned,'Reviewed unified admission changed')
 ids=review['migrationIds']
 need(review['schemaVersion']==1 and ids==sorted(set(ids)),'Exact reviewed unified migration set required')
 if security:
  need(ids==[SECURITY_CENTER_MIGRATION] and review.get('postgresVersion')=='180006'
       and review.get('baselineCanonicalSha256')==SECURITY_CENTER_BASELINE_SHA256,
       'Exact security center migration, baseline and PostgreSQL qualification required')
 elif receipts:
  need(ids==[INVOICE_RECEIPTS_MIGRATION] and review.get('postgresVersion')=='180006'
       and review.get('baselineCanonicalSha256')==INVOICE_RECEIPTS_BASELINE_SHA256
       and review.get('releaseSeedsCount')==94,'Invoice receipt migration or qualification differs')
 elif corrections:
  need('+'.join(ids)==CORRECTION_MIGRATIONS and review.get('postgresVersion')=='180006'
       and review.get('baselineCanonicalSha256')==CORRECTION_BASELINE_SHA256,
       'Exact correction migrations, baseline and PostgreSQL qualification required')
 elif workflow:
  need('+'.join(ids)==CASE_WORKFLOW_MIGRATIONS,'Exact case workflow migrations required')
 else:
  need(len(ids)==(39 if andrey else 37) and ids[0]==UNIFIED_FIRST_MIGRATION,'Exact reviewed unified migration set required')
 return review

def reviewed_unified_delta(review):
 profile='andrey' if review['migrationIds'][-1]==ANDREY_LAST_MIGRATION else 'unified'
 if '+'.join(review['migrationIds'])==CASE_WORKFLOW_MIGRATIONS:profile='case-workflow'
 if review['migrationIds']==[INVOICE_RECEIPTS_MIGRATION]:profile='invoice-receipts'
 if review['migrationIds']==[SECURITY_CENTER_MIGRATION]:profile='security-center'
 if '+'.join(review['migrationIds'])==CORRECTION_MIGRATIONS:profile='corrections'
 delta=read_json(pathlib.Path(__file__).with_name(f'deploy-{profile}-delta.json'))
 need(hashlib.sha256(canonical(delta).encode()).hexdigest()==review['schemaDeltaSha256'],'Reviewed unified schema fixture changed')
 if profile=='security-center':validate_security_delta(delta)
 if profile=='corrections':validate_correction_delta(delta)
 if profile=='invoice-receipts':
  need(all(set(d)=={'added','removed'} and not d['removed'] for d in delta.values())
       and delta['migrations']['added']==[dict(MigrationId=INVOICE_RECEIPTS_MIGRATION,ProductVersion='9.0.9')]
       and unified_new_tables(delta)==['InvoiceCreateReceipts']
       and len(delta['constraints']['added'])==8
       and len(delta['indexes']['added'])==1
       and not any(delta[k]['added'] for k in ('routines','policies','triggers','sequences')),
       'Unexpected invoice receipts schema')
 return delta

def reviewed_migration_ids(value):
 if value is None:return []
 if value==ACT_ANNUAL_MIGRATION:return reviewed_act_annual()['migrationIds']
 if value==PAYMENT_ATTEMPT_MIGRATION:return [PAYMENT_ATTEMPT_MIGRATION]
 if value==PAYMENT_AND_HISTORY_MIGRATIONS:return [PAYMENT_ATTEMPT_MIGRATION,CHAT_HISTORY_MIGRATION]
 if is_unified_migration_list(value):
  ids=reviewed_unified(value)['migrationIds']
  need(value=='+'.join(ids),'Unreviewed unified migration is not authorised')
  return ids
 ids=reviewed_candidate()['migrationIds']
 need(value=='+'.join(ids),'Unreviewed migration is not authorised')
 return ids

def validate_candidate_plan(plan):
 if plan.get('previousRevision')==SECURITY_CENTER_REVISION or plan['expectedMigration']==SECURITY_CENTER_MIGRATION:
  # The installed profile is evidence of the source only. It must never authorize
  # publishing the new binaries without their single required migration.
  need(plan.get('previousRevision')==SECURITY_CENTER_REVISION and plan['expectedMigration']==SECURITY_CENTER_MIGRATION,
       'Security center requires the exact installed revision and mandatory migration')
  baseline={key:plan[key] for key in BASELINE_KEYS}
  need(hashlib.sha256(canonical(dict(baseline,expectedMigration=None)).encode()).hexdigest()
       ==SECURITY_CENTER_INSTALLED_BASELINE_SHA256,'Reviewed security center installed baseline differs')
  need(hashlib.sha256(canonical(baseline).encode()).hexdigest()==SECURITY_CENTER_BASELINE_SHA256,
       'Reviewed security center upgrade baseline differs')
  reviewed_unified_delta(reviewed_unified('+'+ANDREY_LAST_MIGRATION))
  reviewed_unified_delta(reviewed_unified(CASE_WORKFLOW_MIGRATIONS))
 if plan.get('previousRevision')==ACT_TITLE_INSTALLED_REVISION or plan['expectedMigration']==INVOICE_RECEIPTS_MIGRATION:
  need(plan.get('previousRevision')==ACT_TITLE_INSTALLED_REVISION and plan['expectedMigration']==INVOICE_RECEIPTS_MIGRATION,
       'Invoice receipts require the exact 1.14.1014 source and mandatory migration')
  for migration in ('+'+ANDREY_LAST_MIGRATION,CASE_WORKFLOW_MIGRATIONS,SECURITY_CENTER_MIGRATION,CORRECTION_MIGRATIONS):
   reviewed_unified_delta(reviewed_unified(migration))
 elif plan['expectedMigration']==CORRECTION_MIGRATIONS:
  need(plan.get('previousRevision')==COURT_ASSIGNMENT_INSTALLED_REVISION,'Unexpected corrections source revision')
  reviewed_unified_delta(reviewed_unified('+'+ANDREY_LAST_MIGRATION))
  reviewed_unified_delta(reviewed_unified(CASE_WORKFLOW_MIGRATIONS))
  reviewed_unified_delta(reviewed_unified(SECURITY_CENTER_MIGRATION))
 elif plan.get('previousRevision') in ANDREY_INSTALLED_BASELINE_SHA256 and plan['expectedMigration']!=CASE_WORKFLOW_MIGRATIONS:
  baseline={key:plan[key] for key in BASELINE_KEYS}
  need(hashlib.sha256(canonical(baseline).encode()).hexdigest()==ANDREY_INSTALLED_BASELINE_SHA256[plan['previousRevision']],
       'Reviewed installed Andrey baseline differs')
  need(plan['expectedMigration'] is None,'Installed Andrey baseline requires a release without new migrations')
  if plan['previousRevision'] in CORRECTIONS_PROFILE:
   reviewed_unified_delta(reviewed_unified(CORRECTION_MIGRATIONS))
  if plan['previousRevision'] in SECURITY_SCHEMA_REVISIONS:
   reviewed_unified_delta(reviewed_unified(SECURITY_CENTER_MIGRATION))
  if plan['previousRevision'] in CASE_SCHEMA_REVISIONS:
   reviewed_unified_delta(reviewed_unified(CASE_WORKFLOW_MIGRATIONS))
  reviewed_unified_delta(reviewed_unified('+'+ANDREY_LAST_MIGRATION))
  return []
 ids=reviewed_migration_ids(plan['expectedMigration'])
 if is_unified_migration_list(plan['expectedMigration']):
  review=reviewed_unified(plan['expectedMigration'])
  if plan['expectedMigration']==CASE_WORKFLOW_MIGRATIONS:
   need(plan.get('previousRevision')==CASE_WORKFLOW_REVISION,'Unexpected case workflow source revision')
   reviewed_unified_delta(reviewed_unified('+'+ANDREY_LAST_MIGRATION))
  baseline={key:plan[key] for key in BASELINE_KEYS}
  need(hashlib.sha256(canonical(baseline).encode()).hexdigest()==review['baselineCanonicalSha256'],
       'Reviewed unified baseline differs')
  reviewed_unified_delta(review)
  return ids
 annual=ids==[ACT_ANNUAL_MIGRATION]
 baseline_ids=plan.get('expectedBaselineMigrations',[])
 if not ids and (len(baseline_ids)>=228 or ACT_ANNUAL_MIGRATION in baseline_ids):
  previous_ids=[value for value in baseline_ids if value!=ACT_ANNUAL_MIGRATION]
  review=reviewed_act_annual()
  need(len(previous_ids)==227 and baseline_ids==sorted(previous_ids+review['migrationIds'])
       and hashlib.sha256(canonical(previous_ids).encode()).hexdigest()==review['baselineMigrationIdsSha256'],
       'Expected exact installed annual-act migration catalog')
  need(hashlib.sha256(canonical(baseline_ids).encode()).hexdigest()==plan['expectedBaselineMigrationIdsSha256'],
       'Installed annual-act migration catalog pin differs')
 if len(ids)==18 or annual:
  review=reviewed_act_annual() if annual else reviewed_candidate()
  need(plan['previousRevision']==review['previousRevision'],'Reviewed candidate previous revision differs')
  need(plan['expectedReleaseCatalogSha256']==review['releaseCatalogSha256'],'Reviewed candidate catalog differs')
  seeds=plan['expectedReleaseSeeds']
  need(isinstance(seeds,list) and len(seeds)==review['releaseSeedsCount'] and hashlib.sha256(json.dumps(seeds,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()).hexdigest()==review['releaseSeedsSha256'],'Exact reviewed candidate release seeds required')
  if annual:
   need(plan['expectedBaselineMigrationIdsSha256']==review['baselineMigrationIdsSha256'],'Reviewed annual-act baseline history differs')
   need(hashlib.sha256(canonical({key:plan[key] for key in ('expectedProtectedTables', 'minimumRemainingBytes', 'policy', 'previousRevision', 'expectedPreviousApiSha256', 'expectedPreviousMigrationsSha256', 'expectedMigration', 'expectedAddedProtectedTables', 'expectedBaselineMigrations', 'expectedBaselineMigrationRows', 'expectedBaselineMigrationIdsSha256', 'expectedReleaseCatalogSha256', 'expectedReleaseSeeds')}).encode()).hexdigest()==review['baselineCanonicalSha256'],'Reviewed annual-act baseline differs')
  delta=read_json(pathlib.Path(__file__).with_name('deploy-act-annual-delta.json' if annual else 'deploy-roadmap-candidate-delta.json'))
  need(hashlib.sha256(canonical(delta).encode()).hexdigest()==review['schemaDeltaSha256'],'Reviewed candidate schema fixture changed')
 return ids

def instant(value):
 parsed=datetime.datetime.fromisoformat(value.replace('Z','+00:00'))
 return parsed.replace(tzinfo=datetime.timezone.utc) if parsed.tzinfo is None else parsed.astimezone(datetime.timezone.utc)

def canonical(value):return json.dumps(value,sort_keys=True,separators=(',',':'))

def exact_delta(before,after):
 old=Counter(canonical(x) for x in before);new=Counter(canonical(x) for x in after)
 return {'added':[json.loads(row) for row in sorted((new-old).elements())],
         'removed':[json.loads(row) for row in sorted((old-new).elements())]}

def stable_added_trigger(row):
 # PostgreSQL embeds cluster-local OIDs in generated foreign-key trigger names.
 # Keep the complete FK identity, direction, action, enabled state and body;
 # only the engine-generated numeric name is replaced, never a user trigger.
 row=dict(row)
 if row.get('internal') is True and row.get('constraintType')=='f':
  match=re.fullmatch(r'RI_ConstraintTrigger_([ac])_[1-9][0-9]*',row['name'])
  need(match is not None,'Unexpected internal foreign-key trigger identity')
  need(all(isinstance(row.get(key),str) and row[key] for key in ['constraintName','constraintTable','constraintReferencedTable','constraintDefinition']),'Missing exact internal foreign-key binding')
  prefix='CREATE CONSTRAINT TRIGGER "'+row['name']+'" '
  need(row['definition'].startswith(prefix) and row['definition'].count(row['name'])==1,'Internal foreign-key trigger definition/name differs')
  stable='__internal_fk_trigger_'+match[1]+'__'
  row['definition']='CREATE CONSTRAINT TRIGGER "'+stable+'" '+row['definition'][len(prefix):]
  row['name']=stable
 return row

def candidate_row_controls(schema_columns,schema_objects,query):
 defaults={}
 for table,(required,predicate) in CANDIDATE_DEFAULTS.items():
  present={c['name'] for c in schema_columns if c['table']==table}&required
  need(not present or present==required,'Incomplete reviewed candidate columns: '+table)
  defaults[table]=query('SELECT to_json(count(*)) FROM "'+table+'" WHERE '+predicate+';')[0] if present else None
 relations={r['name'] for r in schema_objects['relations'] if r['kind']=='r'}
 counts={table:query('SELECT to_json(count(*)) FROM "'+table+'";')[0] if table in relations else None for table in CANDIDATE_NEW_TABLES}
 return defaults,counts

def act_annual_row_controls(schema_objects,query):
 relations={row['name'] for row in schema_objects['relations'] if row['kind']=='r'}
 return {table:query('SELECT to_json(count(*)) FROM "'+table+'";')[0] if table in relations else None for table in ACT_ANNUAL_NEW_TABLES}

def act_annual_projection(schema_columns,counts,migration_rows,baseline):
 observed={table:[column['name'] for column in schema_columns if column['table']==table]
           for table,count in counts.items() if count is not None}
 columns=observed if baseline is None else baseline.get('actAnnualProjectionColumns',{})
 need(isinstance(columns,dict) and set(columns).issubset(ACT_ANNUAL_NEW_TABLES) and all(columns.values()),
      'Pinned annual-act table projection differs')
 # A pre-migration receipt keeps its empty projection during the additive upgrade.
 baseline_rows=migration_rows if baseline is None else baseline['migrationRows']
 if any(row['MigrationId']==ACT_ANNUAL_MIGRATION for row in baseline_rows):
  need(set(columns)==set(ACT_ANNUAL_NEW_TABLES) and columns==observed,'Pinned annual-act table projection differs')
 return columns

def compare_act_annual_rows(a,b,migrated):
 for state in (a,b):
  need(set(state['actAnnualNewTableCounts'])==set(ACT_ANNUAL_NEW_TABLES),'Annual-act row-control scope changed')
 need(all(value is None for value in a['actAnnualNewTableCounts'].values()),'Annual-act tables already exist in the pre-migration baseline')
 need(all(type(value) is int and value==0 if migrated else value is None for value in b['actAnnualNewTableCounts'].values()),'Annual-act tables contain unexpected startup data')

def compare_installed_act_annual_rows(a,b):
 columns=a.get('actAnnualProjectionColumns')
 need(isinstance(columns,dict) and set(columns)==set(ACT_ANNUAL_NEW_TABLES)
      and columns==b.get('actAnnualProjectionColumns'),'Installed annual-act projection scope changed')
 for table in ACT_ANNUAL_NEW_TABLES:
  need(columns[table] and columns[table]==[c['name'] for c in a['schemaColumns'] if c['table']==table],
       'Installed annual-act projection must include every baseline column: '+table)
 for state in (a,b):
  counts=state['actAnnualNewTableCounts']
  rows=state.get('actAnnualFingerprints')
  need(set(counts)==set(ACT_ANNUAL_NEW_TABLES)
       and isinstance(rows,list) and len(rows)==len(ACT_ANNUAL_NEW_TABLES)
       and {row['table'] for row in rows}==set(ACT_ANNUAL_NEW_TABLES),'Installed annual-act fingerprint scope changed')
  for row in rows:
   table=row['table']
   need(type(row['count']) is int and row['count']>=0 and type(counts[table]) is int
        and row['count']==counts[table] and re.fullmatch('[a-f0-9]{32}',row['hash']),
        'Installed annual-act row count or fingerprint invalid: '+table)
 need(a['actAnnualFingerprints']==b['actAnnualFingerprints'],'Existing annual-act rows changed')

def compare_financial_rows(a,b):
 for key,tables in [('projectionColumns',a['projectionColumns']),('supplementalProjectionColumns',SUPPLEMENTAL_TABLES)]:
  need(set(a[key])==set(tables) and a[key]==b[key],'Candidate all-column projection changed')
  for table in tables:
   need(a[key][table]==[c['name'] for c in a['schemaColumns'] if c['table']==table],'Candidate projection must include every baseline column: '+table)
 need(len(a['supplementalFingerprints'])==len(SUPPLEMENTAL_TABLES) and {r['table'] for r in a['supplementalFingerprints']}==set(SUPPLEMENTAL_TABLES) and a['supplementalFingerprints']==b['supplementalFingerprints'],'Existing cash and request rows changed')

def unified_new_tables(delta):
 return sorted(row['name'] for row in delta['relations']['added'] if row['kind']=='r'
               and row['name'] not in {old['name'] for old in delta['relations']['removed']})

def validate_security_delta(delta):
 # Validate the scope during synthetic qualification, before the complete delta
 # (including all definitions, types, constraints and FK triggers) is pinned.
 need(set(delta)=={'columns','migrations','relations','constraints','indexes','triggers','routines',
                   'sequences','policies','types'} and all(
      set(change)=={'added','removed'} and isinstance(change['added'],list) and change['removed']==[]
      for change in delta.values()),'Security center requires a strictly additive schema delta')
 need(delta['migrations']['added']==[dict(MigrationId=SECURITY_CENTER_MIGRATION,ProductVersion='9.0.9')],
      'Unexpected security center migration or product version')
 tables=set(SECURITY_CENTER_TABLES)
 need(unified_new_tables(delta)==sorted(tables) and not delta['routines']['added'] and not delta['policies']['added'],
      'Unexpected security center tables, routines or policies')
 indexes=delta['indexes']['added']
 audit_index='IX_ObjectAuditEvents_SessionId'
 audit_sql='CREATE INDEX "IX_ObjectAuditEvents_SessionId" ON public."ObjectAuditEvents" USING btree ("SessionId") WHERE ("SessionId" IS NOT NULL)'
 need(len(indexes)==20 and len({row['name'] for row in indexes})==20 and
      all(row['live'] is True and row['ready'] is True and row['valid'] is True for row in indexes) and
      [(row['table'],row['name'],row['definition']) for row in indexes if row['table'] not in tables]
      ==[('ObjectAuditEvents',audit_index,audit_sql)],
      'Unexpected security center indexes')
 relations=delta['relations']['added']
 expected_relations=([(table,'r') for table in tables]+[(row['name'],'i') for row in indexes]+
                     [('SecurityEvents_Id_seq','S')])
 need(sorted((row['name'],row['kind']) for row in relations)==sorted(expected_relations) and
      [row['name'] for row in delta['sequences']['added']]==['SecurityEvents_Id_seq'],
      'Unexpected security center relations or sequences')
 types=delta['types']['added']
 need(sorted(row['name'] for row in types)==sorted(tables|{'_'+table for table in tables}) and
      all(row.get('owner')=='__migration_owner__' for row in relations+types),
      'Unexpected security center types or owners')
 new_relations={row['name'] for row in relations}
 columns=delta['columns']['added']
 existing=[row for row in columns if row['table'] not in new_relations]
 need(tables.issubset({row['table'] for row in columns}) and len(existing)==1 and
      (existing[0]['table'],existing[0]['name'])==SECURITY_CENTER_COLUMN and
      existing[0]['type']=='character varying(32)' and existing[0]['nullable'] is True and
      existing[0]['default'] is None and existing[0]['generated']==existing[0]['identity']=='',
      'Only nullable ObjectAuditEvents.SessionId may extend existing tables')
 need(all(row['table'] in tables and row['validated'] is True for row in delta['constraints']['added']),
      'Unexpected security center constraints')
 children=tables-{'SecurityEvents','SecurityPolicies'}
 triggers=delta['triggers']['added']
 need(Counter(row['constraintTable'] for row in triggers)==Counter({table:4 for table in children}) and
      all(row['internal'] is True and row['enabled']=='O' and row['constraintType']=='f'
          and row['constraintReferencedTable']=='Users' and row['table'] in ('Users',row['constraintTable'])
          and row['constraintName']=='FK_'+row['constraintTable']+'_Users_UserId' for row in triggers),
      'Unexpected security center foreign-key triggers')
 return delta

def validate_correction_delta(delta):
 need(set(delta)=={'columns','migrations','relations','constraints','indexes','triggers','routines','sequences','policies','types'}
      and all(set(change)=={'added','removed'} and isinstance(change['added'],list) and not change['removed']
              for change in delta.values()),'Only additive corrections allowed')
 need(delta['migrations']['added']==[dict(MigrationId=mid,ProductVersion='9.0.9') for mid in CORRECTION_MIGRATIONS.split('+')],
      'Unexpected corrections migration history')
 # PostgreSQL includes index attributes in pg_attribute alongside ordinary columns.
 index_names={row['name'] for row in delta['indexes']['added']}
 need(unified_new_tables(delta)==list(CORRECTION_TABLES)
      and len(index_names)==len(delta['indexes']['added'])==11
      and {row['table'] for row in delta['columns']['added']}==set(CORRECTION_TABLES)|index_names
      and all(row['table'] in CORRECTION_TABLES for row in delta['constraints']['added'])
      and not any(delta[key]['added'] for key in ('routines','policies','triggers')),
      'Unexpected corrections tables, columns or execution rules')
 indexes=delta['indexes']['added']
 need(all(row['live'] is True and row['ready'] is True and row['valid'] is True for row in indexes)
      and sorted((row['table'],row['name']) for row in indexes if row['table'] not in CORRECTION_TABLES)
      ==[('ActLineItem','IX_ActLineItem_InvoiceLineItemId'),('ActLineItem','IX_ActLineItem_SourceKey')],
      'Unexpected corrections indexes')

def correction_existing_tables():
 installed=installed_unified_tables(reviewed_unified_delta(reviewed_unified(SECURITY_CENTER_MIGRATION)))
 return sorted(set(installed)|{'ActLineItem'})

def security_existing_tables(case_delta):
 # Keep every installed row and hash both the extended audit log and the
 # referenced user table without exporting any of their original contents.
 return sorted(set(installed_unified_tables(case_delta))|{'Users','ObjectAuditEvents'})

def unified_existing_tables(delta):
 ids=[row['MigrationId'] for row in delta.get('migrations',{}).get('added',[])]
 if ids==[INVOICE_RECEIPTS_MIGRATION]:
  return installed_unified_tables(reviewed_unified_delta(reviewed_unified(CORRECTION_MIGRATIONS)))
 if ids==CORRECTION_MIGRATIONS.split('+'):
  return correction_existing_tables()
 if ids==[SECURITY_CENTER_MIGRATION]:
  return security_existing_tables(reviewed_unified_delta(reviewed_unified(CASE_WORKFLOW_MIGRATIONS)))
 if ids==CASE_WORKFLOW_MIGRATIONS.split('+'):
  installed=reviewed_unified_delta(reviewed_unified('+'+ANDREY_LAST_MIGRATION))
  # Preserve every previously protected row, including the 1.14.965 additions.
  return sorted(set(unified_existing_tables(installed)+unified_new_tables(installed)+
                    ['StorageCapacityReservations','ClientCases','ClientCaseDocuments','TaskJournalItems',
                     'ContractTerminationProcesses','ContractTerminationReconciliationVersions','InternalChatMessages']))
 andrey=any(row['MigrationId']==ANDREY_LAST_MIGRATION for row in delta.get('migrations',{}).get('added',[]))
 return UNIFIED_EXISTING_TABLES+ANDREY_EXTRA_TABLES if andrey else UNIFIED_EXISTING_TABLES

def unified_added_columns(delta):
 existing_tables=set(unified_existing_tables(delta))
 return [(row['table'],row['name']) for row in delta['columns']['added']
         if row['table'] in existing_tables and (row['table'],row['name']) not in
         {(old['table'],old['name']) for old in delta['columns']['removed']}]

def compare_unified_fingerprints(a,b,protected):
 for table in protected:
  columns=[column['name'] for column in a['schemaColumns'] if column['table']==table]
  need(columns and a['unifiedProjectionColumns'].get(table)==columns,'Complete unified row projection required: '+table)
 need(a['unifiedProjectionColumns']==b['unifiedProjectionColumns']
      and set(a['unifiedProjectionColumns'])==set(protected)
      and len(a['unifiedFingerprints'])==len(protected)
      and {row['table'] for row in a['unifiedFingerprints']}==set(protected)
      and a['unifiedFingerprints']==b['unifiedFingerprints'],'Existing client balances or message outbox changed')

def compare_unified_rows(a,b,delta,migrated):
 compare_unified_fingerprints(a,b,unified_existing_tables(delta))
 for key,expected in (
     ('unifiedNewTableCounts',set(unified_new_tables(delta))),
     ('unifiedNewColumnCounts',{table+'.'+column for table,column in unified_added_columns(delta)})):
  need(set(a[key])==set(b[key])==expected,'Unexpected unified new table or column scope')
  need(all(value is None for value in a[key].values()),'Unified baseline contains new structures')
  need(all(type(value) is int and value==0 if migrated else value is None for value in b[key].values()),
       'Unexpected data in new unified tables or columns')

def require_security_fingerprints(snapshot):
 for prefix in ('','chat','supplemental','actAnnual','unified'):
  tables=snapshot[prefix+'ProjectionColumns' if prefix else 'projectionColumns']
  rows=snapshot[prefix+'Fingerprints' if prefix else 'fingerprints']
  need(len(rows)==len(tables) and {row['table'] for row in rows}==set(tables) and
       all(type(row['count']) is int and row['count']>=0 and isinstance(row['hash'],str)
           and re.fullmatch('[a-f0-9]{32}',row['hash']) for row in rows),
       'Invalid security center protected row evidence')

def compare_candidate_rows(a,b,migrated):
 compare_financial_rows(a,b)
 for key,expected in [('candidateDefaultCounts',CANDIDATE_DEFAULTS),('candidateNewTableCounts',CANDIDATE_NEW_TABLES)]:
  need(set(a[key])==set(expected) and set(b[key])==set(expected),'Candidate row-control scope changed')
  need(all(value is None for value in a[key].values()),'Candidate baseline is not the installed pre-migration state')
  need(all(value==0 and type(value) is int if migrated else value is None for value in b[key].values()),'Candidate new fields or tables contain unexpected data')

def compare_payment_attempt_schema(a,b,expected=PAYMENT_ATTEMPT_DELTA_SHA256):
 need(set(a['schemaObjects'])==set(b['schemaObjects']),'Schema object categories changed')
 owners=[r['owner'] for r in a['schemaObjects']['relations'] if r['name']=='__EFMigrationsHistory']
 need(len(owners)==1 and isinstance(owners[0],str) and owners[0],'Migration history owner unavailable')
 delta={'columns':exact_delta(a['schemaColumns'],b['schemaColumns']),
        'migrations':exact_delta(a['migrationRows'],b['migrationRows'])}
 delta.update({name:exact_delta(a['schemaObjects'][name],b['schemaObjects'][name]) for name in a['schemaObjects']})
 for category,change in delta.items():
  if category=='triggers':change['added']=[stable_added_trigger(row) for row in change['added']]
  for row in change['added']:
   if 'owner' in row:
    need(row['owner']==owners[0],'Unexpected migration object owner')
    row['owner']='__migration_owner__'
  change['added'].sort(key=canonical)
 need(hashlib.sha256(canonical(delta).encode()).hexdigest()==expected,'Unexpected migration schema or history delta')

def is_postgres18(version):
 return type(version) is int and 180000<=version<190000

def unified_schema_digest(migrations,server_version):
 # PostgreSQL 18 records the new NOT NULL column as its own constraint.
 # Pin the complete measured delta so an omitted or extra constraint is fatal.
 if is_andrey_review(migrations) and is_postgres18(server_version):
  return ANDREY_POSTGRES18_DELTA_SHA256
 return reviewed_unified(migrations)['schemaDeltaSha256']

def installed_unified_tables(delta):
 # Also fingerprint all rows created since the reviewed migration, including
 # non-empty case journals, folder bindings, refund requests and SMS intents.
 return sorted(set(unified_existing_tables(delta)+unified_new_tables(delta)))

def validate_installed_andrey_source(snapshot,revision):
 need(is_postgres18(snapshot.get('serverVersionNum')),'Installed Andrey baseline requires PostgreSQL 18')
 schema=[snapshot['schemaColumns'],snapshot['schemaObjects']]
 expected=CASE_INSTALLED_SCHEMA_SHA256 if revision in CASE_SCHEMA_REVISIONS else ANDREY_INSTALLED_SCHEMA_SHA256
 if revision in SECURITY_SCHEMA_REVISIONS:expected=SECURITY_INSTALLED_SCHEMA_SHA256
 if revision in CORRECTIONS_PROFILE:expected=CORRECTIONS_INSTALLED_SCHEMA_SHA256
 need(hashlib.sha256(canonical(schema).encode()).hexdigest()==expected,
      'Installed Andrey schema or ownership differs')
 if revision in (TASK_LINKS_INSTALLED_REVISION,CONTRACT_REVIEW_INSTALLED_REVISION,TERMINATION_CLIENT_INSTALLED_REVISION,MAX_TASK_ALERTS_INSTALLED_REVISION,CALENDAR_SCOPE_INSTALLED_REVISION,CALENDAR_TOTALS_INSTALLED_REVISION,CASE_FINANCE_INSTALLED_REVISION,ACT_TITLE_INSTALLED_REVISION):
  required=TASK_LINKS_REQUIRED_RELEASES
  if revision in (CONTRACT_REVIEW_INSTALLED_REVISION,TERMINATION_CLIENT_INSTALLED_REVISION,MAX_TASK_ALERTS_INSTALLED_REVISION,CALENDAR_SCOPE_INSTALLED_REVISION,CALENDAR_TOTALS_INSTALLED_REVISION,CASE_FINANCE_INSTALLED_REVISION,ACT_TITLE_INSTALLED_REVISION):
   required={**required,'2026-12-28-payplanner-task-contract-review':'1.14.1008'}
  # Identical snapshots cannot reveal an update already absent before startup.
  if revision in (TERMINATION_CLIENT_INSTALLED_REVISION,MAX_TASK_ALERTS_INSTALLED_REVISION,CALENDAR_SCOPE_INSTALLED_REVISION,CALENDAR_TOTALS_INSTALLED_REVISION,CASE_FINANCE_INSTALLED_REVISION,ACT_TITLE_INSTALLED_REVISION):
   required={**required,'2026-12-29-payplanner-termination-client-link':'1.14.1009'}
  if revision in (MAX_TASK_ALERTS_INSTALLED_REVISION,CALENDAR_SCOPE_INSTALLED_REVISION,CALENDAR_TOTALS_INSTALLED_REVISION,CASE_FINANCE_INSTALLED_REVISION,ACT_TITLE_INSTALLED_REVISION):
   required={**required,'2026-12-29-payplanner-max-task-alerts':'1.14.1010'}
  if revision in (CALENDAR_SCOPE_INSTALLED_REVISION,CALENDAR_TOTALS_INSTALLED_REVISION,CASE_FINANCE_INSTALLED_REVISION,ACT_TITLE_INSTALLED_REVISION):
   required={**required,'2026-12-29-payplanner-calendar-scope':'1.14.1011'}
  if revision in (CALENDAR_TOTALS_INSTALLED_REVISION,CASE_FINANCE_INSTALLED_REVISION,ACT_TITLE_INSTALLED_REVISION):
   required={**required,'2026-12-29-payplanner-calendar-totals':'1.14.1012'}
  if revision in (CASE_FINANCE_INSTALLED_REVISION,ACT_TITLE_INSTALLED_REVISION):
   required={**required,'2026-12-30-payplanner-case-finance-uploads-acts-clients':'1.14.1013'}
  if revision==ACT_TITLE_INSTALLED_REVISION:
   required={**required,'2026-12-30-payplanner-task-revision-act-title':'1.14.1014'}
  for identity,version in required.items():
   versions=[r.get('Version') for r in snapshot['releaseRows'] if r['ReleaseId']==identity]
   need(versions==[version],'Missing or invalid installed release '+version)

def compare_releases(a,b,plan,phase):
 need(a['releaseSeen']==b['releaseSeen'],'Release read markers changed during read-only delivery')
 ids=reviewed_migration_ids(plan['expectedMigration'])
 candidate=len(ids)==18
 annual=ids==[ACT_ANNUAL_MIGRATION]
 receipts=ids==[INVOICE_RECEIPTS_MIGRATION]
 if receipts:
  need(plan.get('previousRevision')==ACT_TITLE_INSTALLED_REVISION,'Unexpected invoice receipts source')
 if candidate or annual or receipts:
  review=reviewed_unified(INVOICE_RECEIPTS_MIGRATION) if receipts else reviewed_act_annual() if annual else reviewed_candidate()
  need(len(plan['expectedReleaseSeeds'])==review['releaseSeedsCount'] and hashlib.sha256(json.dumps(plan['expectedReleaseSeeds'],ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()).hexdigest()==review['releaseSeedsSha256'],'Exact reviewed candidate release seeds required')
 if phase=='unchanged':
  need(a['releaseRows']==b['releaseRows'] and a['releaseItems']==b['releaseItems'],'Release catalog changed before startup')
  return
 old={r['ReleaseId']:r for r in a['releaseRows']};new={r['ReleaseId']:r for r in b['releaseRows']}
 need(len(old)==len(a['releaseRows']) and len(new)==len(b['releaseRows']),'Duplicate release identity')
 seeds={r['releaseId']:r for r in plan['expectedReleaseSeeds']}
 need(len(seeds)==len(plan['expectedReleaseSeeds']) and len(seeds)<=(review['releaseSeedsCount'] if candidate or annual or receipts else 20),'Exact reviewed release seeds required')
 need(not set(old)&set(seeds) and set(new)==set(old)|set(seeds),'Unexpected release insertion/removal or stale baseline')
 for identity,row in old.items():need(new[identity]==row,'Previously published/manual release row changed')
 old_ids={r['Id'] for r in old.values()}
 need([r for r in b['releaseItems'] if r['AppReleaseId'] in old_ids]==a['releaseItems'],'Previously published/manual release items changed')
 need(len({r['Id'] for r in b['releaseRows']})==len(b['releaseRows']),'Duplicate release numeric identity')
 need(len({r['Id'] for r in b['releaseItems']})==len(b['releaseItems']),'Duplicate release item numeric identity')
 for identity,seed in seeds.items():
  row=new[identity];need(type(row['Id']) is int and row['Id']>0 and row['Id'] not in old_ids,'New release numeric identity invalid')
  expected={'Id':row['Id'],'ReleaseId':identity,'Version':seed['version'].strip(),'ReleasedAt':row['ReleasedAt'],'Title':seed['title'].strip(),'Summary':seed['summary'].strip(),'IsActive':seed['isActive'],'Source':seed.get('source','agent').strip(),'CreatedAt':row['CreatedAt'],'UpdatedAt':row['UpdatedAt'],'CreatedByUserId':None,'CreatedByUserName':None,'UpdatedByUserId':None,'UpdatedByUserName':None}
  need(row==expected and instant(row['ReleasedAt'])==instant(seed['releasedAt']),'Unexpected new release contents')
  need(instant(a['utc'])<=instant(row['CreatedAt'])<=instant(b['utc']) and row['CreatedAt']==row['UpdatedAt'],'New release timestamps outside stopped-baseline/startup window')
  actual=sorted([r for r in b['releaseItems'] if r['AppReleaseId']==row['Id']],key=lambda r:(r['SortOrder'],r['Id']))
  expected_items=[{'Id':item['Id'],'AppReleaseId':row['Id'],'Type':s['type'].strip().lower(),'Text':s['text'].strip(),'SortOrder':n} for n,(item,s) in enumerate(zip(actual,seed['items']))]
  need(len(actual)==len(seed['items']) and actual==expected_items,'New release item content/order differs')
 need(all(r['AppReleaseId'] in {x['Id'] for x in b['releaseRows']} for r in b['releaseItems']),'Orphan release item')

def compare(plan_path,a_path,b_path,phase):
 need(phase in ['unchanged','startup'],'Unknown comparison boundary')
 plan,a,b=map(read_json,[plan_path,a_path,b_path])
 admitted_ids=validate_candidate_plan(plan)
 candidate=len(admitted_ids)==18
 annual=admitted_ids==[ACT_ANNUAL_MIGRATION]
 unified=is_unified_migration_list(plan['expectedMigration'])
 security=admitted_ids==[SECURITY_CENTER_MIGRATION]
 andrey_installed=security or plan.get('previousRevision') in ANDREY_INSTALLED_BASELINE_SHA256
 need(a['schemaVersion']==b['schemaVersion']==2 and a['baselineSha256'] is None,'Immutable stopped baseline required')
 need(b['baselineSha256']==digest(a_path),'Later proof not bound to exact baseline bytes')
 need(a.get('serverVersionNum')==b.get('serverVersionNum'),'PostgreSQL version changed during delivery')
 if andrey_installed:
  validate_installed_andrey_source(a,plan['previousRevision'])
  if security or plan['previousRevision'] in SECURITY_SCHEMA_REVISIONS:
   require_security_fingerprints(a)
   require_security_fingerprints(b)
  if not security and plan['expectedMigration'] not in (CASE_WORKFLOW_MIGRATIONS,CORRECTION_MIGRATIONS):
   profile=CASE_WORKFLOW_MIGRATIONS if plan['previousRevision'] in CASE_SCHEMA_REVISIONS else '+'+ANDREY_LAST_MIGRATION
   if plan['previousRevision'] in SECURITY_SCHEMA_REVISIONS:profile=SECURITY_CENTER_MIGRATION
   if plan['previousRevision'] in CORRECTIONS_PROFILE:profile=CORRECTION_MIGRATIONS
   compare_unified_fingerprints(a,b,installed_unified_tables(reviewed_unified_delta(reviewed_unified(profile))))
 need(a['fingerprints']==b['fingerprints'],'Protected rows/counts/all-column contents changed')
 need(a['projectionColumns']==b['projectionColumns'],'Pinned all-column projection changed')
 migrated=phase=='startup' and bool(admitted_ids)
 am=a['controls']['migrations']
 post_annual=andrey_installed or ((not admitted_ids or unified) and len(plan['expectedBaselineMigrations'])==228)
 post_candidate=((not admitted_ids or annual) and len(am)==227) or post_annual
 history=plan['expectedMigration']==PAYMENT_AND_HISTORY_MIGRATIONS or candidate or post_candidate
 if candidate:compare_candidate_rows(a,b,migrated)
 if annual:compare_act_annual_rows(a,b,migrated)
 if post_annual:compare_installed_act_annual_rows(a,b)
 if post_candidate:compare_financial_rows(a,b)
 if unified:compare_unified_rows(a,b,reviewed_unified_delta(reviewed_unified(plan['expectedMigration'])),migrated)
 if history:
  need(set(a['chatProjectionColumns'])==set(CHAT_TABLES) and a['chatProjectionColumns']==b['chatProjectionColumns'],'Chat projection scope changed')
  for table in CHAT_TABLES:
   need(a['chatProjectionColumns'][table]==[c['name'] for c in a['schemaColumns'] if c['table']==table],'Chat baseline projection must include every existing column')
  need(len(a['chatFingerprints'])==len(CHAT_TABLES) and {row['table'] for row in a['chatFingerprints']}==set(CHAT_TABLES) and a['chatFingerprints']==b['chatFingerprints'],'Existing chat rows or read states changed')
  if post_candidate:
   need(type(a['chatHistoryNonDefaults']) is int and a['chatHistoryNonDefaults']==b['chatHistoryNonDefaults'],'Installed personal history state changed')
  else:
   need(a['chatHistoryNonDefaults'] is None,'Unexpected pre-existing history columns')
   need(b['chatHistoryNonDefaults']==(0 if migrated else None),'Existing personal history state changed')
 if migrated:
  if unified:expected_schema=unified_schema_digest(plan['expectedMigration'],a.get('serverVersionNum'))
  elif annual:expected_schema=reviewed_act_annual()['schemaDeltaSha256']
  elif candidate:expected_schema=reviewed_candidate()['schemaDeltaSha256']
  else:expected_schema=PAYMENT_AND_HISTORY_DELTA_SHA256 if history else PAYMENT_ATTEMPT_DELTA_SHA256
  compare_payment_attempt_schema(a,b,expected_schema)
 else:need(a['schemaColumns']==b['schemaColumns'] and a['schemaObjects']==b['schemaObjects'],'Unexpected schema mutation')
 need({k:v for k,v in a['controls'].items() if k!='migrations'}=={k:v for k,v in b['controls'].items() if k!='migrations'},'Protected financial/integrity controls changed')
 expected_migration_count=(277 if plan.get('previousRevision') in CORRECTIONS_PROFILE else
                           274 if plan.get('previousRevision') in SECURITY_SCHEMA_REVISIONS else
                           273 if plan.get('previousRevision') in CASE_SCHEMA_REVISIONS else
                           267 if andrey_installed else 228 if post_annual else 227 if post_candidate else 209)
 need(len(am)==expected_migration_count and am==plan['expectedBaselineMigrations'],'Baseline is not the accepted installed migration catalog')
 need(hashlib.sha256(json.dumps(am,sort_keys=True,separators=(',',':')).encode()).hexdigest()==plan['expectedBaselineMigrationIdsSha256'],'Baseline migration catalog pin differs')
 need(len(a['migrationRows'])==len(am) and a['migrationRows']==plan['expectedBaselineMigrationRows'],'Full baseline migration rows/ProductVersion must remain exact')
 if migrated:need(b['controls']['migrations']==sorted(am+admitted_ids),'Unexpected migration IDs after startup')
 else:need(a['controls']==b['controls'] and a['migrationRows']==b['migrationRows'],'Migration history or ProductVersion changed before authorised startup')
 require_clean_controls(a['controls'])
 require_clean_controls(b['controls'])
 need(set(a['projectionColumns'])==set(plan['expectedProtectedTables']) and len(a['fingerprints'])==16,'Exact protected16 table scope required')
 for table in POLICY_TABLES:
  columns=[c for c in a['schemaColumns'] if c['table']==table]
  need(a['projectionColumns'][table]==[c['name'] for c in columns] and POLICY_COLUMN in a['projectionColumns'][table],'Seller policy must participate in complete row fingerprints')
  policy=[c for c in columns if c['name']==POLICY_COLUMN]
  need(len(policy)==1,'Missing or duplicate installed Seller policy column')
  c=policy[0]
  need(c['type']=='character varying(32)' and c['nullable'] is True and c['default'] is None and c['identity']=='' and c['generated']=='' and c['collation'] in ['pg_catalog.default','pg_catalog."default"'],'Installed Seller policy shape changed')
 need(a['newPolicyNonNullCounts']==b['newPolicyNonNullCounts'] and set(a['newPolicyNonNullCounts'])==set(POLICY_TABLES) and all(type(v) is int and v>=0 for v in a['newPolicyNonNullCounts'].values()),'Existing policy values/counts changed')
 compare_releases(a,b,plan,'unchanged' if phase=='unchanged' or not plan['expectedReleaseSeeds'] else 'startup')
 print(json.dumps({'status':'passed','phase':phase,'protectedTables':16,'protectedChatTables':len(CHAT_TABLES) if history else 0,'protectedSupplementalTables':len(SUPPLEMENTAL_TABLES) if candidate or post_candidate else 0,'protectedActAnnualTables':len(ACT_ANNUAL_NEW_TABLES) if post_annual else 0,'allColumnsAndRowsExact':True,'migrationHistory209Exact':len(am)==209,'migrationBaselineCount':len(am),'releaseCatalogUnchanged':a['releaseRows']==b['releaseRows'] and a['releaseItems']==b['releaseItems'],'reviewedReleaseSeeds':len(plan['expectedReleaseSeeds']) if phase=='startup' else 0,'baselineSha256':digest(a_path)}))

def main():
 if len(sys.argv)>1 and sys.argv[1]=='--compare':
  need(len(sys.argv)==6,'Expected plan/baseline/current/phase')
  compare(*sys.argv[2:]);sys.exit(0)

 need(len(sys.argv) in [2,3],'Expected output path and optional immutable baseline')
 baseline=read_json(sys.argv[2]) if len(sys.argv)==3 else None
 baseline_sha=digest(sys.argv[2]) if baseline is not None else None
 source_revision=os.environ.get('PAYPLANNER_DEPLOY_SOURCE_REVISION')
 corrections=os.environ.get('PAYPLANNER_DEPLOY_CORRECTIONS')=='1'
 need(not corrections or source_revision==COURT_ASSIGNMENT_INSTALLED_REVISION,'Unexpected corrections proof source')
 security=source_revision==SECURITY_CENTER_REVISION
 andrey_installed=security or source_revision in ANDREY_INSTALLED_BASELINE_SHA256

 def sql_literal(value):return "'"+value.replace("'","''")+"'"
 def sql_ident(value):return '"'+value.replace('"','""')+'"'

 PSQL=['sudo','-n','-u','postgres','psql','-X','-q','-At','-v','ON_ERROR_STOP=1','-d','payplanner']
 def query(sql):
  r=subprocess.run(PSQL,input="BEGIN READ ONLY; SET LOCAL statement_timeout='30s'; SET LOCAL lock_timeout='2s'; SET LOCAL jit=off;\n"+sql+'\nCOMMIT;',text=True,capture_output=True,timeout=45)
  if r.returncode:raise RuntimeError(r.stderr[:1500])
  return [json.loads(x) for x in r.stdout.splitlines() if x.strip()]
 server_version=query("SELECT to_json(current_setting('server_version_num')::int);")[0]
 if andrey_installed:need(is_postgres18(server_version),'Installed Andrey baseline requires PostgreSQL 18')
 tables=query('''SELECT to_json(c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND (c.relname IN ('TaskJournalItems','Payments','PaymentResponsibles','PaymentRemainderTransfers','MoneyOperations','Invoices') OR c.oid IN (SELECT conrelid FROM pg_constraint WHERE contype='f' AND confrelid='"TaskJournalItems"'::regclass)) AND c.relname NOT IN ('GoogleCalendarSyncLogs','YandexCalendarSyncLogs','UserNotifications','InternalChatMessages','InternalChatThreads') ORDER BY c.relname;''')
 assert {'TaskJournalItems','GoogleCalendarTaskLinks','YandexCalendarTaskLinks','Payments','MoneyOperations','Invoices'}.issubset(tables)
 # Keep the original dynamically discovered protected set; add the two affected document tables.
 # Only these two reviewed new tables can join the original dynamically found
 # task set; their empty startup state is checked separately, never ignored.
 tables=sorted((set(tables)|{'Acts','Contracts'})-set(CANDIDATE_LINKED_TABLES))
 schema_columns=query('''SELECT jsonb_build_object('table',c.relname,'name',a.attname,'position',a.attnum,'type',format_type(a.atttypid,a.atttypmod),'nullable',NOT a.attnotnull,'default',pg_get_expr(d.adbin,d.adrelid),'identity',a.attidentity,'generated',a.attgenerated,'collation',CASE WHEN a.attcollation=0 THEN NULL ELSE quote_ident(cn.nspname)||'.'||quote_ident(co.collname) END) FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum LEFT JOIN pg_collation co ON co.oid=a.attcollation LEFT JOIN pg_namespace cn ON cn.oid=co.collnamespace WHERE n.nspname='public' AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum;''')
 schema_objects={}
 schema_objects['relations']=query('''SELECT jsonb_build_object('name',c.relname,'kind',c.relkind,'persistence',c.relpersistence,'owner',pg_get_userbyid(c.relowner),'options',c.reloptions,'rowSecurity',c.relrowsecurity,'forceRowSecurity',c.relforcerowsecurity,'partition',CASE WHEN c.relispartition THEN pg_get_expr(c.relpartbound,c.oid) ELSE NULL END,'view',CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid,true) ELSE NULL END) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname;''')
 schema_objects['constraints']=query('''SELECT jsonb_build_object('table',r.relname,'name',c.conname,'definition',pg_get_constraintdef(c.oid,true),'validated',c.convalidated,'deferrable',c.condeferrable,'deferred',c.condeferred) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace LEFT JOIN pg_class r ON r.oid=c.conrelid WHERE n.nspname='public' ORDER BY r.relname,c.conname;''')
 schema_objects['indexes']=query('''SELECT jsonb_build_object('table',r.relname,'name',x.relname,'definition',pg_get_indexdef(i.indexrelid),'valid',i.indisvalid,'ready',i.indisready,'live',i.indislive) FROM pg_index i JOIN pg_class x ON x.oid=i.indexrelid JOIN pg_class r ON r.oid=i.indrelid JOIN pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname='public' ORDER BY r.relname,x.relname;''')
 schema_objects['triggers']=query('''SELECT jsonb_build_object('table',r.relname,'name',t.tgname,'definition',pg_get_triggerdef(t.oid,true),'enabled',t.tgenabled,'internal',t.tgisinternal,'constraintName',c.conname,'constraintType',c.contype,'constraintTable',cr.relname,'constraintReferencedTable',rr.relname,'constraintDefinition',CASE WHEN c.oid IS NULL THEN NULL ELSE pg_get_constraintdef(c.oid,true) END) FROM pg_trigger t JOIN pg_class r ON r.oid=t.tgrelid JOIN pg_namespace n ON n.oid=r.relnamespace LEFT JOIN pg_constraint c ON c.oid=t.tgconstraint LEFT JOIN pg_class cr ON cr.oid=c.conrelid LEFT JOIN pg_class rr ON rr.oid=c.confrelid WHERE n.nspname='public' ORDER BY r.relname,t.tgname;''')
 schema_objects['routines']=query('''SELECT jsonb_build_object('name',p.proname,'identity',pg_get_function_identity_arguments(p.oid),'kind',p.prokind,'definitionMd5',md5(CASE WHEN p.prokind IN ('f','p') THEN pg_get_functiondef(p.oid) ELSE p.prosrc END),'owner',pg_get_userbyid(p.proowner),'config',p.proconfig) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' ORDER BY p.proname,pg_get_function_identity_arguments(p.oid);''')
 schema_objects['sequences']=query('''SELECT jsonb_build_object('name',c.relname,'type',format_type(s.seqtypid,NULL),'start',s.seqstart,'increment',s.seqincrement,'max',s.seqmax,'min',s.seqmin,'cache',s.seqcache,'cycle',s.seqcycle) FROM pg_sequence s JOIN pg_class c ON c.oid=s.seqrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname;''')
 schema_objects['policies']=query('''SELECT to_jsonb(p) FROM pg_policies p WHERE p.schemaname='public' ORDER BY p.tablename,p.policyname;''')
 schema_objects['types']=query('''SELECT jsonb_build_object('name',t.typname,'kind',t.typtype,'baseType',format_type(t.typbasetype,t.typtypmod),'notNull',t.typnotnull,'default',t.typdefault,'owner',pg_get_userbyid(t.typowner),'enumLabels',(SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid=t.oid)) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' ORDER BY t.typname;''')
 migration_rows=query('''SELECT to_jsonb(h) FROM "__EFMigrationsHistory" h ORDER BY "MigrationId";''')
 unified_columns,unified_counts,unified_table_counts={},{},{}
 if andrey_installed or pathlib.Path(__file__).with_name('deploy-unified-review.json').is_file():
  profile='+'+ANDREY_LAST_MIGRATION if pathlib.Path(__file__).with_name('deploy-andrey-review.json').is_file() else None
  workflow=(source_revision==CASE_WORKFLOW_REVISION
            and pathlib.Path(__file__).with_name('deploy-case-workflow-review.json').is_file())
  installed_delta=reviewed_unified_delta(reviewed_unified(profile))
  case_schema=workflow or source_revision in CASE_SCHEMA_REVISIONS
  delta=reviewed_unified_delta(reviewed_unified(CASE_WORKFLOW_MIGRATIONS)) if case_schema else installed_delta
  # The original 16-table scope stays exact. The newly linked task tables
  # have their own complete empty-data proof at the startup boundary.
  known_new_tables=unified_new_tables(delta)
  tables=sorted(set(tables)-set(known_new_tables)-set(unified_new_tables(installed_delta)))
  if source_revision in CORRECTIONS_PROFILE:
   # These tables may already contain payments and invoice corrections. Hash every row, including ActLineItem.
   unified_tables=installed_unified_tables(reviewed_unified_delta(reviewed_unified(CORRECTION_MIGRATIONS)))
   known_new_tables=('InvoiceCreateReceipts',) if source_revision==ACT_TITLE_INSTALLED_REVISION else ()
   added_columns=()
  elif source_revision in SECURITY_SCHEMA_REVISIONS:
   # All session tables and the audit link already exist. Compare every column, including nonempty rows.
   unified_tables=(correction_existing_tables() if corrections else
                   installed_unified_tables(reviewed_unified_delta(reviewed_unified(SECURITY_CENTER_MIGRATION))))
   known_new_tables=CORRECTION_TABLES if corrections else ()
   added_columns=()
  elif security:
   # Qualification captures the same columns before the security delta exists.
   # Admission still requires the reviewed fixture and its independent hash.
   unified_tables=security_existing_tables(delta)
   known_new_tables=SECURITY_CENTER_TABLES
   added_columns=[SECURITY_CENTER_COLUMN]
  else:
   unified_tables=installed_unified_tables(delta) if andrey_installed and not workflow else unified_existing_tables(delta)
   added_columns=unified_added_columns(delta)
  for table in unified_tables:
   observed=[column['name'] for column in schema_columns if column['table']==table]
   unified_columns[table]=observed if baseline is None else baseline['unifiedProjectionColumns'][table]
  for table in known_new_tables:
   exists=any(row['name']==table and row['kind']=='r' for row in schema_objects['relations'])
   unified_table_counts[table]=query('SELECT to_json(count(*)) FROM public.'+sql_ident(table)+';')[0] if exists else None
  for table,column in added_columns:
   exists=any(row['table']==table and row['name']==column for row in schema_columns)
   predicate=' IS DISTINCT FROM false' if (table,column)==('TaskJournalParticipants','IsObserverSubscription') else ' IS NOT NULL'
   unified_counts[table+'.'+column]=query('SELECT to_json(count(*)) FROM public.'+sql_ident(table)
      +' WHERE '+sql_ident(column)+predicate+';')[0] if exists else None
 projection_columns={t:[c['name'] for c in schema_columns if c['table']==t] for t in tables} if baseline is None else baseline['projectionColumns']
 need(set(projection_columns)==set(tables),'Pinned protected table set differs')
 chat_columns={t:[c['name'] for c in schema_columns if c['table']==t] for t in CHAT_TABLES} if baseline is None else baseline['chatProjectionColumns']
 need(set(chat_columns)==set(CHAT_TABLES) and all(chat_columns[t] for t in CHAT_TABLES),'Pinned chat table scope differs')
 supplemental_columns={t:[c['name'] for c in schema_columns if c['table']==t] for t in SUPPLEMENTAL_TABLES} if baseline is None else baseline['supplementalProjectionColumns']
 need(set(supplemental_columns)==set(SUPPLEMENTAL_TABLES) and all(supplemental_columns.values()),'Pinned cash/request table scope differs')
 candidate_defaults,candidate_new_tables=candidate_row_controls(schema_columns,schema_objects,query)
 act_annual_counts=act_annual_row_controls(schema_objects,query)
 act_annual_columns=act_annual_projection(schema_columns,act_annual_counts,migration_rows,baseline)
 history_columns={c['name'] for c in schema_columns if c['table']=='InternalChatMembers'}
 new_history_columns={'HistoryHiddenThroughMessageId','HistoryVisibilityRevision'}
 need(not (history_columns & new_history_columns) or new_history_columns.issubset(history_columns),'Incomplete personal history schema')
 history_non_defaults=query('SELECT to_json(count(*)) FROM "InternalChatMembers" WHERE "HistoryHiddenThroughMessageId" IS NOT NULL OR "HistoryVisibilityRevision"<>0;')[0] if new_history_columns.issubset(history_columns) else None
 policy_non_null={}
 for table in POLICY_TABLES:
  exists=any(c['table']==table and c['name']==POLICY_COLUMN for c in schema_columns)
  policy_non_null[table]=query('SELECT to_json(count(*)) FROM public.'+sql_ident(table)+' WHERE '+sql_ident(POLICY_COLUMN)+' IS NOT NULL;')[0] if exists else None
 release_rows=query('''SELECT to_jsonb(r) FROM "AppReleases" r ORDER BY "ReleaseId";''')
 release_items=query('''SELECT to_jsonb(r) FROM "AppReleaseItems" r ORDER BY "Id";''')
 release_seen=query('''SELECT jsonb_build_object('count',count(*),'hash',md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' ORDER BY to_jsonb(t)->>'Id',to_jsonb(t)::text),''))) FROM "AppReleaseSeen" t;''')[0]

 def fingerprints(targets,projections):
  checks=[]
  for table in targets:
   assert table.replace('_','').isalnum()
   columns=projections[table]
   assert columns and len(columns)==len(set(columns))
   selected=','.join('t.'+sql_ident(n) for n in columns)
   checks.append(query("SELECT jsonb_build_object('table',"+sql_literal(table)+",'count',count(*),'hash',md5(coalesce(string_agg(md5(rowdata::text),'' ORDER BY rowdata->>'Id',rowdata::text),'')))::text FROM (SELECT to_jsonb(original) AS rowdata FROM (SELECT "+selected+" FROM public."+sql_ident(table)+" t) original) projected;")[0])
  return checks
 checks=fingerprints(tables,projection_columns)
 chat_checks=fingerprints(CHAT_TABLES,chat_columns)
 supplemental_checks=fingerprints(SUPPLEMENTAL_TABLES,supplemental_columns)
 act_annual_checks=fingerprints(sorted(act_annual_columns),act_annual_columns)
 unified_checks=fingerprints(sorted(unified_columns),unified_columns)
 controls=query('''SELECT jsonb_build_object('legacyActive',(SELECT count(*) FROM "TaskJournalItems" WHERE "ClientBillingClassification"='legacy' AND NOT "IsDeleted"),'pendingContractor',(SELECT count(*) FROM "TaskJournalItems" t JOIN "Users" u ON u."Id"=t."AssigneeUserId" WHERE NOT t."IsDeleted" AND t."ContractorPaymentEnabled" AND t."ContractorPaymentId" IS NULL AND u."IsExternalContractor" AND round(t."ContractorPaymentAmount",2)>0 AND ((NOT t."ContractorPaymentOnResult" AND t."ContractorPaymentDueDate" IS NOT NULL) OR (t."ContractorPaymentOnResult" AND lower(t."Status")='done' AND t."ContractorPaymentResultDelayDays" BETWEEN 0 AND 365))),'invalidIndexes',(SELECT count(*) FROM pg_index WHERE NOT indisvalid),'invalidConstraints',(SELECT count(*) FROM pg_constraint WHERE NOT convalidated),'migrations',(SELECT jsonb_agg("MigrationId" ORDER BY "MigrationId") FROM "__EFMigrationsHistory"));''')[0]
 require_clean_controls(controls)
 out=dict(schemaVersion=2,utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),fingerprints=checks,controls=controls,baselineSha256=baseline_sha,projectionColumns=projection_columns,chatProjectionColumns=chat_columns,chatFingerprints=chat_checks,chatHistoryNonDefaults=history_non_defaults,supplementalProjectionColumns=supplemental_columns,supplementalFingerprints=supplemental_checks,candidateDefaultCounts=candidate_defaults,candidateNewTableCounts=candidate_new_tables,actAnnualNewTableCounts=act_annual_counts,actAnnualProjectionColumns=act_annual_columns,actAnnualFingerprints=act_annual_checks,schemaColumns=schema_columns,schemaObjects=schema_objects,migrationRows=migration_rows,newPolicyNonNullCounts=policy_non_null,releaseRows=release_rows,releaseItems=release_items,releaseSeen=release_seen)
 out.update(unifiedProjectionColumns=unified_columns,unifiedFingerprints=unified_checks,
            unifiedNewTableCounts=unified_table_counts,unifiedNewColumnCounts=unified_counts,serverVersionNum=server_version)
 target=pathlib.Path(sys.argv[1]);target.write_text(json.dumps(out,indent=2));os.chmod(target,0o600)
 print(json.dumps(dict(tables=len(checks),tasks=next(t['count'] for t in checks if t['table']=='TaskJournalItems'),calendarLinks=sum(t['count'] for t in checks if t['table'] in ('GoogleCalendarTaskLinks','YandexCalendarTaskLinks')),pendingTaskBackfills=0)))

if __name__ == '__main__':
 main()

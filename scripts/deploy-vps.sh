#!/usr/bin/env bash
# CI delivery derived from the accepted stopped backup/offsite/install boundary.
# Package provenance comes from actual trusted Actions needs, not local R12 results.
# No SSH transport and no database restore are implemented here.
set -Eeuo pipefail
umask 077
if [[ "$#" -eq 0 ]]; then
  printf '%s\n' 'NOEXEC: draft only; no server inspection or mutation performed.'
  printf '%s\n' 'Entry: bash deploy-vps.sh --execute backup|install|abort <reviewed-plan-sha256>'
  exit 0
fi
[[ "$#" -eq 3 && "$1" == '--execute' ]] || exit 64
PHASE="$2"
[[ "$PHASE" == backup || "$PHASE" == install || "$PHASE" == abort ]] || exit 64
PLAN_SHA="$3"
HERE="$(cd -- "$(dirname -- "$0")" && pwd -P)"
SELF="$HERE/deploy-vps.sh"
PLAN="$HERE/installer-plan.json"
DB_PROOF="$HERE/deploy-db-proof.py"
HISTORY_PROOF="$HERE/deploy-history-source-proof.py"
STOPPED_PROOF="$HERE/deploy-stopped-source-proof.py"
[[ "$EUID" -eq 0 && "$PLAN_SHA" =~ ^[a-f0-9]{64}$ ]] || exit 65

# Only nonsecret, pinned data is read. Never source a shell config/production env.
CONFIG_VALUES="$(python3 - "$PLAN" "$PLAN_SHA" "$SELF" "$DB_PROOF" "$HISTORY_PROOF" "$PHASE" <<'PY'
import hashlib,importlib.util,json,pathlib,re,sys
sys.dont_write_bytecode=True
p,expected,self_path,db_path,history_path,phase=sys.argv[1:]
def need(ok,msg):
    if not ok:raise SystemExit(msg)
def sha(p):
    with pathlib.Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def read(p):return json.loads(pathlib.Path(p).read_text(encoding='utf-8'))
def pin(row):
    n=row['serverRelativePath'];q=pathlib.PurePosixPath(n)
    need(not q.is_absolute() and q.as_posix()==n and '..' not in q.parts and '\\' not in n,'Unsafe evidence path')
    target=pathlib.Path(p).parent/n
    need(target.resolve().is_relative_to(pathlib.Path(p).parent.resolve()),'Evidence escapes the reviewed directory')
    need(not target.is_symlink() and target.is_file() and sha(target)==row['sha256'],'Pinned evidence mismatch')
    return target
need(sha(p)==expected,'Unreviewed plan bytes');c=read(p)
need(c['rootAccepted'] is True and c['runAuthorised'] is True and c['phase']==phase,'NOEXEC: phase not authorised')
need(c['status']=='ROOT_ADOPTED_FINAL_DELIVERY' and c['quietWindowAccepted'] is True,'Delivery/quiet window not adopted')
need(sha(self_path)==c['installerSha256'] and sha(db_path)==c['databaseProofSha256'],'Installer/database-proof changed')
need(re.fullmatch('[a-f0-9]{64}',c['historyProofSha256'] or '') and sha(history_path)==c['historyProofSha256'],'History proof changed')
need(sha(pathlib.Path(p).parent/'deploy-stopped-source-proof.py')==c['stoppedProofSha256'],'Stopped source proof changed')
rev,old=c['releaseSha'],c['previousRevision']
need(isinstance(rev,str) and re.fullmatch('[a-f0-9]{40}',rev) and rev!=old,'Exact new 40-hex commit required')
current_baseline=old!='e85d1f22d795b78ca8c3543eb3b14410c3a75747'
corrections=c['expectedMigration']==('20261226111501_AddPaymentContractCorrectionsPostgreSql+'
    '20261226133001_AddInvoiceServiceChangesPostgreSql+20261227010001_AddPaymentServiceCorrectionsPostgreSql')
if current_baseline or corrections:
    # Match the reviewed deployment baseline, including the release seeds.
    baseline_keys=('expectedProtectedTables','minimumRemainingBytes','policy','previousRevision',
        'expectedPreviousApiSha256','expectedPreviousMigrationsSha256','expectedMigration',
        'expectedAddedProtectedTables','expectedBaselineMigrations','expectedBaselineMigrationRows',
        'expectedBaselineMigrationIdsSha256','expectedReleaseCatalogSha256','expectedReleaseSeeds')
    baseline_bytes=json.dumps({key:c[key] for key in baseline_keys},sort_keys=True,separators=(',',':')).encode('ascii')
    accepted_baselines={'25907b00684747aed32782135658bdd2745c664f':'1497466a62d6825dc1f3484e44c5e57501314170a5a8d7e861b023c042465fa6',
        '9dc737ed3ae1b586789bbfcee34036db6e8bb728':'743b88d6ca93e8c96254874aa94deb181cbddb49be8e592902dbfe8be596ce8a',
        '109faa2090db3fad5c9caebe7df04b3e715357b0':'df19386fe6b8c0073236f7e7a3f6ab9ea21e68c00e90d8de893f3251ae0e8fe6',
        'ad121fcdf0e5eeb09e4cd5a5b2f8e6d2ae6923ca':'2aa59852f97a37011f134df8ce0aa67d7164d59e86f6e4fa647f491ab8db06c4',
        '9b694842ee333ae248abe54346715dc573663514':'7c246a762e07837f46915c9fbb47ce35b4d68fbcb234c4696bdaa1492101f3e3',
        '44f4fcb57aec41e03d64c272b03cbe0ed61c9729':'3dbbec17018cc97890521ac6af47585fe5c2e6a525d8256baf724f34d35b8a09',
        '44e2f153634a2d38d8c2a46b78ab278e86c1a7f7':'7f5abb3ce7051e8af8d44a2ae7a3bcbaa6ffe14ac5a15715eebefc672a442966',
        '7b2a1da78b976c3e0b6f8b1e8613d9576e0e0359':'c2c25d37f45baa3952648274eaceeb5b49419e93e313eaa320ce4cb0b0407150',
        '0132ebfd3a296dce168756cf5735f2a25a500d3c':'8e20d2882de30f0bda2da30499d02b86b06ba1f06927e4d99bef78725cb87863',
        '0ebcb3ca06ef55dcc81df6cf7d9b1d8701c15c60':'86f9fa9d19c39a372a45a608fe1ed8493189b95e5adccf0d1d4742c5536d3c0d',
        'cb0acfda16708b0077b5d7bb0b0ab3dbe3f4dc66':'a5175e1b0ead3e9b829fc66a1055a3516d4a2840acae583cc244af40e13a9c2e',
        '05708a5eb775dbfef27f6a3654b47e822bae0792':'74d5610cbf19ca733f571b0be4ec5c9bfc673931c434dcadd2bd83665f334f64',
        '6ed290fc0bb5e6ab98a8b09caaa41bee0f56f58c':'f51a7b98b820c6fb3c8b327d70ca7e7bcabeae9fe9b70cd356d74427131e2e97',
        'b1861a89252e4d9fb0826315cea4b9ba4c0ecaf0':'f4ad38ccb06e242523786f69a0c742ac5e8803572d0d8293e80953bc320cfd4c',
        '794d3cd30f3a598ed5fd08b5663b19e14a8f39dd':'ada1ca921e0152012df4d7811ddd5aff95d44d27ec9c76b33059e1ac3cb73585',
        '36e1e3ef543f0794cd9eafb7a65efb2d39aa9492':'e215b2b3a5786b1e0df285185def5b8b17fdcb5c7d31960e680a8fe982ccc5f8',
        '5d1520e802ff5c02b0b249ef342e82a0898b16ab':'565393b799a8b2700e247b420e641d0632d6afb57625fa8634d48ec0c20e2cf1',
        '2546aa67f6f753a2791671e18f4215ec66c136b9':'bb7055e646b371e63cd78aad3f8c9cad9624f04f8ce6bca12f14be44636453c4',
        '1d22c130013436b8f493225ddc7b2b9ee2b20ae0':'a732429e24bfcd82bbfaa0f57b83fcf63bffe69cb4fe334f706a3d40527e9664',
        '4d1517ac6c222fa121ab6aefff6bea4039117a27':'6d73c65075e20544f0784fc87f04d858a81ee2a8bb5762d1ace2ee389bb24205',
        '96399d57a600b6690ddbe2ef54e0bb2ed8722d07':'8b40065a039ec6e6189bb03554d8776a4bda918e376d14c55648a03df5b37926',
        '9dcae78b33ba42ff447b2120e5ce8f6e94c4f577':'9640cacab4df572218a8af7d16da5bddc8647fdf61324803536d6feefc40e075',
        '785fb75c08b60bbc8c180c2e3bc95abc6b6c3b50':'117c522751bc8e99d1c26cb6772da28a0d23cfc7484985059e6cdfcd2c514c55',
        '88100587115ffd2363fab2105cb5df2a3912475f':'8896da61615a97ac89e90bc7ca9333a4f85b0b6587b741718a5aa87eb8f1690f',
        '57bb12270800d22ac0d320d35a80355ffe747a39':'a5043f0206913f11c880dae97670fb1a2610b31118f212e291daa2d275279359',
        'fe10d3cedd3218a11d83266ac74e9a9d7965b13a':'801e638be1d5330f7742983c85061925d46d10f9f8bfee26c2ef88c79b1b7cab',
        '046ee33af6f8dd8747dd92be09eb78f5b8296f63':'6e194ec7bbde8a70de378a8cb833500cf370287d95a9389c4d475080f3d27398',
        '9b91fa9eed15e0174bf786f4ac40f7069bcb843a':'61e85b1f10147b6a5508f687ff05f87ff84fd9e1fa91a1fa289e160b2c6cadff',
        '402f8904d00d336af7fcfc545cd47f4b39928413':'4b0f1a726d3de25f4067ae59409d0f8a35abf710660e5e03f60086d8f61f4712',
        '6c4e3c7c8c971ee34d7acaaeb66d91781e0cde65':'d1b681b5683365490a300f6291e85062b815efd656472ced0cc1abf4b5628eb3',
        '3b734bdee63494ad5529dd1c253220ca0effd6af':'4c904b98a20f066727f1e6917af4a01a4afac6795566b92a78db26be2c0ee769',
        'f0a996a5b2e683998ca6f358fd0fa63ff7209d41':'5004244882f481122fb6ccd7680a7de9784343dd9942df6080f1ba74f42d7d72',
        'f337f41e23368ac423eadbe6d196bfcc183748cb':'e64deaa3b51412019157e6ff6d70e4d61eaedcc38eb7acf88b86f7f82113ccb1',
        '169662a38ed735e0ba558228165a4453b68e199b':'cc573da98a8af20632278767802a05084d0a26d677f242e3feb927cb51feb12a',
        '738954ecf0baa2a78277e3680e1a4716668ceb75':'4d2a400daa1608e2f16c589c9788285b6366056ef318039fe7ea8c349b96c962',
        'e9fbf827844451d0f3cbafc27d3f4e59ee1ad080':'6fb04e50a13ebc442a8bd494f7ba165a4dac3ffafcfd5c333fb8b253b436b36e',
        'bb0d3ee40d888e0275d4d22f1d819fb8dda4d05d':'ac4668595b2d6cea3f4d9d51518ed7f9003c7bc77a95bf4a537c8c47396bcf54',
        '6917f53b1bb7dfaf4c37f5022e500215901ef5ac':'bcd9261052da40456699cb2ca746bfa0223c861adbbaed0f1f5f00af2a463161',
        'fc809afec7489199ee8e3551732490f2bfe73b1e':'cf31d10e87904d425882b183b2b23e46ebc418f5f495fa87de8887501c4788a8',
        '1bf2edb90dce31347de9197b9aac94444fb44c55':'81b92fca10835a1f7c37db7b2ef6ea42ff2e90b33e64857ad237cddb0b7e694c',
        'aa866289fec50ce9f36d1bcf1a4dcdb4428ce98d':'f0a3d6702192e1478245a6f2c4409d10a35bb571f1a9ce3a2e9620f01c729f18',
        '2fe009004d292d253496d43e5c26f4a1fcf4e51e':'c0893a1aac63a5bd787b1105d4939017184a5a6992506f6042623cea85f2551c',
        'bc3cd01c42f7faad04bc706b9f3bdae9d46ef48c':'7d7105c42f7c41490ea95dce081647005cb661acf2d68f7571dbcf3ca151ff76',
        'f16aa96a8678ccfd26d3eb32d73b892d08f4aaa3':'a4c3118850e78e0c2255564970dc2269c75cb244c598d07cbbe50ed7e2609e7c',
        'b752d13b82250e4b239ed9b6725599c66b047b45':'f39e71d5afcc2f7e4f500ecb13c79c2121a38eb9c7c063d2139c8f22a70c654f',
        '37e99e9e806e6552cd51e7d9e8f6d6b7c7a6ca28':'06a9b1d057b280fd22401373cede1efcc69fd2b07bde3a0f5e241d5d44fbd3dc',
        'b0a59b1017783ef6d1c476d269104786f44c1afd':'7af37922a7ab05f81ce50cf46ddfd2f1d52dfd24f7212fbfefc5006669b16217',
        '434d1b80e5c791fdbf1fd789387ec670185081d6':'546e476d3a1ae832a381aa288750df2eeda2223b6b8c7764b9bb5b71d624cbf0',
        '983558e1268d6ef7f2847816ef6f9b9c419f8f7a':'60792d67e988261278cde8fbb7c6fa1fe7b61dda297aee8558ccb23007827655',
        '031ef6ea338655068d6154f867de41a10c3f0025':'ace2ab24bf49af6766b9ba3bfeb93854ece0d681a975abf6e11f50cc04c97a72',
        '2d880c7316cbb1d9f0a9f3ffde5c1473a13ad282':'100e640896f0d695a8503c3ba1bb62d32e5f1b54938a36beda8eb974251b853d',
        'dd15272c5011c3febeccaefe231ec457a24df665':'7f5b3c29e322924b52af40f964b7f40481117ad1f57584a601cbdcf5a87efaae'}
    if isinstance(c['expectedMigration'],str) and c['expectedMigration'].startswith('20261130180407_AddContractTerminationProcessesPostgreSql+'):
        baseline_hash='df5a49296dcd7c017a2993d1b55f9d6e502ba68e7c7bc3781291328005858b85' if c['expectedMigration'].endswith('+20261203153001_AddTaskObserverSubscriptionsPostgres') else '61f67ba93a32e57debe9dd873c0ca78ccb744f09c2e3687642981f060db14951'
        accepted_baselines={'0132ebfd3a296dce168756cf5735f2a25a500d3c':baseline_hash}
    if isinstance(c['expectedMigration'],str) and c['expectedMigration'].startswith('20261202093137_AddSignatureSnapshotAttemptIndexPostgreSql+'):
        accepted_baselines={'dd15272c5011c3febeccaefe231ec457a24df665':'5571b37c5c3a6444790407c5c06c4eda0a23568a4432f66926bd567ddac91d65'}
    if c['expectedMigration']=='20261214080905_AddSecurityCenterPostgreSql':
        accepted_baselines={'1ae00787b782f1faea18164f26f0f9b5c02a1396':'f2591daae95a67c6de5d2b5d3d9483eba80bf1e1b717fc9ab0945dee083487cb'}
    if corrections:
        accepted_baselines={'aa866289fec50ce9f36d1bcf1a4dcdb4428ce98d':'ec77992f2b5a8777b78e276b8b2d3ca6f4cf4d14d5e2a05188c0e6086904a940'}
    if old=='4a61a7964925af997a764ebe4e2bb1d1b8afe981' or c['expectedMigration']=='20261227130010_AddInvoiceCreateReceiptsPostgreSql':
        need(old=='4a61a7964925af997a764ebe4e2bb1d1b8afe981' and c['expectedMigration']=='20261227130010_AddInvoiceCreateReceiptsPostgreSql',
             'Invoice receipt migration requires installed 1.14.1014')
        accepted_baselines={'4a61a7964925af997a764ebe4e2bb1d1b8afe981':'4257f91ab4c80bb9fc54b186bae5ec2e16c721741ca016737763db88d85bb594'}
    need(old in accepted_baselines and hashlib.sha256(baseline_bytes).hexdigest()==accepted_baselines[old],
        'Reassess changed production baseline')
need(re.fullmatch('[0-9]{8}T[0-9]{6}Z',c['backupUtc'] or ''),'Explicit backup identity required')
for v in [c['archive']['sha256'],c['expectedApiSha256'],c['expectedPreviousApiSha256'],c['expectedMigrationsSha256'],c['expectedPreviousMigrationsSha256']]:
    need(isinstance(v,str) and re.fullmatch('[a-f0-9]{64}',v),'Actual artifact/archive SHA missing')
need(type(c['archive']['bytes']) is int and c['archive']['bytes']>0,'Actual archive size missing')
need(type(c['minimumRemainingBytes']) is int and c['minimumRemainingBytes']>=3*1024**3,'Reserve below reviewed floor')
need(c['policy']==dict(localEvidenceIsCI=False,automaticDatabaseRestore=False,productionDataRepair=False,sendRealNotificationsForSmoke=False,sourceOrArtifactRebuild=False,credentialInThisPlan=False),'Policy changed')
spec=importlib.util.spec_from_file_location('deployment_database_proof',db_path)
proof=importlib.util.module_from_spec(spec);spec.loader.exec_module(proof)
try:admitted_ids=proof.validate_candidate_plan(c)
except AssertionError as error:need(False,'Only reviewed additive migrations are permitted: '+str(error))
need(c['expectedAddedProtectedTables']==[] and len(c['expectedProtectedTables'])==16 and all(t in c['expectedProtectedTables'] for t in ['Acts','Contracts','Payments','TaskJournalItems']),'All16 installed protected tables remain in scope')
need(c['rollbackAfterStartup']=='halt-for-manual-review','Unqualified backward restart forbidden')
need(c['offsiteHistoryReceipt']['serverRelativePath']=='history-offsite-verified.json' and c['historyManifest']['serverRelativePath']=='history-manifest.json','Only fixed reviewed history evidence paths are allowed')
h=read(pin(c['offsiteHistoryReceipt']));hm=read(pin(c['historyManifest']))
need(h['schemaVersion']==2 and h['rootAccepted'] is True and h['verifiedOutsideVps'] is True and h['historyRoot']=='/opt/payplanner/shared/backups','Complete offsite history-v2 adoption required')
need(h['currentManifestSha256']==c['historyManifest']['sha256'] and hm['schemaVersion']==1 and hm['root']=='/opt/payplanner/shared/backups','History manifest binding differs')
need(all(h[n] is True for n in ['sourceBeforeAfterExact','allCurrentEntriesCovered','allFileHashesMatched','allEntryMetadataMatched','fullDiskReadbackVerifiedInClosedClient','retainedForRecovery','previousRecoveryPointRetained']),'Incomplete history-v2 proof')
need(h['nativeDeltaTarExitCode']==0 and h['nativeDeltaTarAclXattrFlags'] is True and h['localEvidenceIsCI'] is False,'Native history delta not qualified')
refs=h['archiveReferences']
incremental=h.get('status')=='verified-complete-base-plus-two-deltas-history'
need(len(refs)==(3 if incremental else 2) and all(re.fullmatch('[a-f0-9]{64}',a['sha256']) and type(a['bytes']) is int and a['bytes']>0 for a in refs),'Complete base/delta archives required')
need(len(hm['entries'])==h['sourceEntryCount'] and sum(e['kind']=='file' for e in hm['entries'])==h['sourceFileCount'],'History source counts differ')
need(set(h['coverage'])=={e['path'] for e in hm['entries']} and all(type(v) is int and 0<=v<len(refs) for v in h['coverage'].values()),'History coverage differs')
if incremental:
    need(h['qualifiedReleaseSha']==rev and h['authorisedCandidate']==rev,'Incremental recovery release differs')
    indices=set(h['coverage'].values())
    need(len({a['sha256'] for a in refs})==3,'All three independent archives required')
    need(all(h['coverage'][e['path']]==2 for e in hm['entries'] if e['kind']=='directory'),'Directory metadata must be refreshed')
    need(all(re.fullmatch('[a-f0-9]{64}',v) for v in [h['baseManifestSha256'],h['previousManifestSha256'],h['previousCoverageSha256'],h['previousRecoveryReceipt']['sha256']]),'Missing previous recovery proof')
    need(len(h['archives'])==3 and all(all(ref[k]==info[k] for k in ('sha256','bytes','entryCount')) for ref,info in zip(refs,h['archives'])),'Archive evidence differs')
profile='legacy'
if 'historyTransfer' in c or 'manualTransfer' in h or 'retainedDeltaCoverage' in h:
    import base64,runpy
    rules=runpy.run_path(history_path)
    profile=rules['PROFILE']
    check=c['historyTransfer']
    transfer=h['manualTransfer']
    need(incremental and transfer['profile']==check['profile']==profile,'Explicit transfer profile required')
    need(check['previousRevision']==old and check['releaseSha']==rev,'Transfer revision mismatch')
    need(transfer['manifestSha256']==check['manifestSha256']==h['currentManifestSha256'],'Unreviewed transfer source')
    need(h['previousRecoveryReceipt']['sha256']=='2702b23997286c896864c652ba61750e1e4821112e06b8dc6ed021e45aaf306c','Wrong prior recovery point')
    need(transfer['archiveSha256']==refs[0]['sha256']==rules['BASE_TAR'],'Wrong manual backup archive')
    need(transfer['manualEntriesSha256']==rules['MANUAL_DIGEST'] and h['sourceHardlinkRecords']==[],'Manual transfer differs')
    need(re.fullmatch('[a-f0-9]{64}',check['rollbackSha256']) and all(check['rollbackSha256']!=a['sha256'] for a in refs),'Separate rollback required')
    if old=='e9fbf827844451d0f3cbafc27d3f4e59ee1ad080':
        need(check['rollbackSha256']=='fea1a5f836f7aed2f114001b48f4945fe5700ee3a2285d6dac083e13d4fd3872','Wrong 991 rollback archive')
    if old=='bb0d3ee40d888e0275d4d22f1d819fb8dda4d05d':
        need(check['rollbackSha256']=='77cf2a9fb1d8fd3b2b6e0a0fc81c785a745e309a6fd744c206adf9deaec0273a','Wrong 992 rollback archive')
    if old=='6917f53b1bb7dfaf4c37f5022e500215901ef5ac':
        need(check['rollbackSha256']=='44c6661b54a7b617b75f65f57be84194f326c23b9309411a9976f4ea12c91286','Wrong 993 rollback archive')
    if old=='fc809afec7489199ee8e3551732490f2bfe73b1e':
        need(check['rollbackSha256']=='1d38cac035c145bdbcfd753f03e6dbc53dde7ebc007add3d9a7d13d5ea93e9e3','Wrong 994 rollback archive')
    if old=='1bf2edb90dce31347de9197b9aac94444fb44c55':
        need(check['rollbackSha256']=='1288525592e488959a2c8abe236f2550055c67f66a6f3a6169c3f59e58efeb06','Wrong 995 rollback archive')
    if old=='aa866289fec50ce9f36d1bcf1a4dcdb4428ce98d':
        need(check['rollbackSha256']=='05e20747d19df432afdc48914a69f42bf4bbc27c69c41e40baf672fd8d3b26e5','Wrong 996 rollback archive')
    if old=='2fe009004d292d253496d43e5c26f4a1fcf4e51e':
        need(check['rollbackSha256']=='aff9d44afa3eb7ed53d41f5e43efdaddf07ca8bcc6dc182c95a5b077fd53a4df','Wrong 1000 rollback archive')
    if old=='f16aa96a8678ccfd26d3eb32d73b892d08f4aaa3':
        need(check['rollbackSha256']=='9228290a4311bf8d7fa1b27ad4697d77c8b94904f08d21ba4f549c45e41984e1','Wrong 1002 rollback archive')
    if old=='b752d13b82250e4b239ed9b6725599c66b047b45':
        need(check['rollbackSha256']=='9454148c40c336de94fd1c995ed0baf92e7fe19b7d85e31bafb3c4d462262a39','Wrong 1007 rollback archive')
    if old=='37e99e9e806e6552cd51e7d9e8f6d6b7c7a6ca28':
        need(check['rollbackSha256']=='a3918ee72e043669651a323a0b84555102bd557d0cf6fcd7fabbbe508fdeb820','Wrong 1008 rollback archive')
    if old=='b0a59b1017783ef6d1c476d269104786f44c1afd':
        need(check['rollbackSha256']=='aadd4e7ab6c628127f2af2b3ab50abfe44f53a856c2c0138a9aaa4b6bea781ec','Wrong 1009 rollback archive')
    if old=='434d1b80e5c791fdbf1fd789387ec670185081d6':
        need(check['rollbackSha256']=='9474d7c3cfe5589e2778e3a74c394df696d71e80ac091af99302f90514e5e370','Wrong 1010 rollback archive')
    if old=='983558e1268d6ef7f2847816ef6f9b9c419f8f7a':
        need(check['rollbackSha256']=='ae7a3d3688a36a98f20a9df9caf541e062eaf75655a11a2fc552198bbcc726ec','Wrong 1011 rollback archive')
    if old=='4a61a7964925af997a764ebe4e2bb1d1b8afe981':
        need(check['rollbackSha256']=='3ae11029ea386d00a7b22727e54ba7533060e67377a101eff3e1b7489daf4020','Wrong 1014 rollback archive')
    if old=='2d880c7316cbb1d9f0a9f3ffde5c1473a13ad282':
        need(check['rollbackSha256']=='84c8d1c2c5e351f2b7614e8f13dfa424adbd825389d87e4af75c252320617a84','Wrong 1013 rollback archive')
    if old=='031ef6ea338655068d6154f867de41a10c3f0025':
        need(check['rollbackSha256']=='3a146d89c5b0c75b51b4280311cc4e35b22f4db0ee1d5a8d48f4b850c423a2d9','Wrong 1012 rollback archive')
    if old=='bc3cd01c42f7faad04bc706b9f3bdae9d46ef48c':
        need(check['rollbackSha256']=='4b95ff2fa330387a0aa641eac44cbce82804ea21333354b3769b928f79f9dc2a','Wrong 1001 rollback archive')
    rules['validate_transfer'](base64.b64decode(transfer['originalManifestBase64'],validate=True),hm['entries'])
    if 'retainedDeltaCoverage' in h:
        need(indices=={0,2},'Unexpected extra coverage')
        retained=h['retainedDeltaCoverage']
        rules['validate_retained_delta'](retained,{row['path']:row for row in hm['entries']},h['previousManifestSha256'],refs[1]['sha256'])
        indices.update(retained.values())
if incremental:need(indices=={0,1,2},'All three archives must be covered')
coverage=(json.dumps(h['coverage'],ensure_ascii=True,sort_keys=True,separators=(',',':'))+'\n').encode('ascii')
need(hashlib.sha256(coverage).hexdigest()==h['coverageSha256'],'History coverage checksum differs')
q=read(pin(c['qualificationReceipt']))
need(q['schemaVersion']==1 and q['executionKind']=='github-actions-qualified-artifacts' and q['ciQualified'] is True and q['releaseSha']==rev,'Actual CI qualification required')
need(q['repository']=='Xsenus/PayPlanner' and q['ref']=='refs/heads/main' and q['job']=='deploy' and q['workflowSha']==rev,'Trusted main workflow identity required')
need(re.fullmatch('[1-9][0-9]*',q['runId']) and re.fullmatch('[1-9][0-9]*',q['runAttempt']),'Actual CI run identity required')
need(set(q['needs'])=={'frontend','backend-format','backend'} and all(v['result']=='success' for v in q['needs'].values()),'All required producer jobs must succeed')
need(re.fullmatch('xsenus-local-v1:[a-f0-9]{64}',q['backendArtifactId']) and re.fullmatch('xsenus-local-v1:[a-f0-9]{64}',q['frontendArtifactId']) and q['backendArtifactId']!=q['frontendArtifactId'],'Exact qualified artifact IDs required')
need(q['needs']['backend']['outputs']['backend-artifact-id']==q['backendArtifactId'] and q['needs']['frontend']['outputs']['frontend-artifact-id']==q['frontendArtifactId'],'Artifact producer binding differs')
need(q['needs']['backend']['outputs']['manifest-sha']==q['backendManifestSha256'] and re.fullmatch('[a-fA-F0-9]{64}',q['backendManifestSha256']),'Backend strict manifest union required')
need(q['backendPackageFiles'] and len(q['frontendRawFiles'])==c['expectedFrontendRawFileCount'] and all(n in q['frontendRawFiles'] for n in ['index.html','payplanner-app-cache.js','payplanner-push-worker.js','payplanner-worker.js']),'Complete qualified package maps required')
need('deploy-revision.txt' not in q['frontendRawFiles'],'Revision is bound separately')
need(admitted_ids==proof.reviewed_migration_ids(c['expectedMigration']) and c['expectedAddedProtectedTables']==[],'Unreviewed database migration or protected table rejected')
need(q['expectedReleaseSeeds']==c['expectedReleaseSeeds'],'Only the reviewed new release entries may be inserted')
if len(admitted_ids)==18 or current_baseline:
    need(q.get('activeReleaseJsonSha256')==c['expectedReleaseCatalogSha256'] and q['backendPackageFiles'].get('AppReleases/releases.json')==c['expectedReleaseCatalogSha256'],'Qualified candidate catalog binding differs')
if phase=='install':pin(c['offsiteReceipt'])
print('|'.join([rev,old,c['backupUtc'],c['archive']['sha256'],str(c['archive']['bytes']),c['expectedApiSha256'],c['expectedPreviousApiSha256'],c['expectedMigrationsSha256'],str(c['minimumRemainingBytes']),c['expectedPreviousMigrationsSha256'],str(int(corrections)),profile]))
PY
)" || exit 65
IFS='|' read -r REV OLD BACKUP_UTC ARCHIVE_SHA ARCHIVE_BYTES API_SHA OLD_API_SHA MIGRATIONS_SHA RESERVE OLD_MIGRATIONS_SHA CORRECTIONS HISTORY_PROFILE <<< "$CONFIG_VALUES"
SERVICE=payplanner.service
APP=/opt/payplanner/app
BE=/opt/payplanner/app/backend
FE=/opt/payplanner/app/frontend
PUBLIC=/var/www/crm.elitpravo.com
SHARED=/opt/payplanner/shared
HISTORY=/opt/payplanner/shared/backups
ENV_FILE=/opt/payplanner/shared/payplanner.env
KEYS=/opt/payplanner/shared/data-protection-keys
FILES=/opt/payplanner/shared/files
ARCHIVE="/tmp/payplanner_${REV}.tar.gz"
STAGE="/opt/payplanner-deploy-staging/$REV-$BACKUP_UTC"
BACKUP="/opt/payplanner/deploy-backups/manual-$REV-$BACKUP_UTC"
VALIDATION_MARKER="$APP/.deploy-validation-pending"
[[ ! -e "$VALIDATION_MARKER" && ! -L "$VALIDATION_MARKER" ]] || { printf '%s\n' 'Previous startup validation marker requires recovery review.' >&2; exit 67; }
exec 9>/run/lock/payplanner-manual-deploy.lock
flock -n 9 || exit 66
for path in "$APP" "$BE" "$FE" "$PUBLIC" "$SHARED" "$KEYS" "$FILES"; do
  [[ -d "$path" && ! -L "$path" ]] || { printf '%s\n' 'Reassess missing/redirected application/shared path.' >&2; exit 67; }
done
[[ -f "$ENV_FILE" && ! -L "$ENV_FILE" ]] || exit 67
# Do not silently delete a backend-local persistent store or follow nested links.
[[ -z "$(find "$BE" "$FE" "$PUBLIC" -type l -print -quit)" ]] || exit 67
[[ ! -d "$BE/App_Data" || -z "$(find "$BE/App_Data" -type f -print -quit)" ]] || { printf '%s\n' 'Backend-local App_Data needs explicit preservation review.' >&2; exit 67; }
for tool in python3 rsync tar sha256sum systemctl curl pg_restore sudo flock; do command -v "$tool" >/dev/null; done
revision_is() {
  for p in "$APP/REVISION" "$APP/.deploy-revision" "$FE/deploy-revision.txt" "$PUBLIC/deploy-revision.txt"; do
    [[ -f "$p" && ! -L "$p" && "$(tr -d '\r\n' < "$p")" == "$1" ]] || return 1
  done
}
space_at_least() {
  local available
  available="$(df --output=avail -B1 "$APP" | tail -n 1)" || return "$?"
  [[ "$available" =~ ^[[:space:]]*([0-9]+)[[:space:]]*$ ]] || return 1
  available="${BASH_REMATCH[1]}"
  if (( available < $1 )); then
    printf 'Insufficient disk reserve: available_bytes=%s required_bytes=%s\n' "$available" "$1" >&2
    return 1
  fi
}
file_sha() { sha256sum -- "$1" | cut -d ' ' -f 1; }
db_proof() {
  if [[ "$1" == "$BACKUP/database-before.json" || "$1" == "$BACKUP/database-active.json" ]]; then
    PAYPLANNER_DEPLOY_SOURCE_REVISION="$OLD" PAYPLANNER_DEPLOY_CORRECTIONS="$CORRECTIONS" python3 "$DB_PROOF" "$1" > "$1.summary.private.json" || return "$?"
  else
    PAYPLANNER_DEPLOY_SOURCE_REVISION="$OLD" PAYPLANNER_DEPLOY_CORRECTIONS="$CORRECTIONS" python3 "$DB_PROOF" "$1" "$BACKUP/database-before.json" > "$1.summary.private.json" || return "$?"
  fi
  python3 -B - "$PLAN" "$1" "$DB_PROOF" <<'PY'
import importlib.util,json,sys
plan,snapshot,proof_path=sys.argv[1:]
c,p=(json.load(open(n,encoding='utf-8')) for n in [plan,snapshot])
assert sorted(r['table'] for r in p['fingerprints'])==sorted(c['expectedProtectedTables']+c['expectedAddedProtectedTables'])
if p['baselineSha256'] is None:
 import hashlib
 assert p['controls']['migrations']==c['expectedBaselineMigrations'],'Installed migration history differs; no rebaseline/startup permitted'
 assert hashlib.sha256(json.dumps(p['controls']['migrations'],sort_keys=True,separators=(',',':')).encode()).hexdigest()==c['expectedBaselineMigrationIdsSha256']
 assert p['migrationRows']==c['expectedBaselineMigrationRows'],'Full installed migration rows/ProductVersion differ; no rebaseline/startup permitted'
 assert all(type(v) is int and v>=0 for v in p['newPolicyNonNullCounts'].values()),'Expected installed nullable policy columns required'
 spec=importlib.util.spec_from_file_location('database_proof',proof_path)
 proof=importlib.util.module_from_spec(spec);spec.loader.exec_module(proof)
 if c['previousRevision']==proof.SECURITY_CENTER_REVISION or c['previousRevision'] in proof.ANDREY_INSTALLED_BASELINE_SHA256:
  proof.validate_installed_andrey_source(p,c['previousRevision'])
assert all(p['controls'][n]==0 for n in ['legacyActive','pendingContractor','invalidIndexes','invalidConstraints'])
PY
}
same_db() {
  python3 "$DB_PROOF" --compare "$PLAN" "$1" "$2" "${3:-unchanged}"
}
preserved_tree() {
  python3 - "$ENV_FILE" "$KEYS" "$FILES" "$BE/appsettings.json" "$BE/appsettings.Production.json" /etc/systemd/system/payplanner.service /etc/systemd/system/payplanner.service.d > "$1" <<'PY'
import hashlib,json,os,pathlib,stat,sys
out={}
for root_name in sys.argv[1:]:
    root=pathlib.Path(root_name)
    paths=[root]+sorted(root.rglob('*')) if root.is_dir() and not root.is_symlink() else [root]
    for p in paths:
        try:s=p.lstat()
        except FileNotFoundError:out[str(p)]={'absent':True};continue
        r={'mode':stat.S_IMODE(s.st_mode),'uid':s.st_uid,'gid':s.st_gid}
        if stat.S_ISLNK(s.st_mode):r['link']=os.readlink(p)
        elif stat.S_ISREG(s.st_mode):
            with p.open('rb') as f:r['sha256']=hashlib.file_digest(f,'sha256').hexdigest()
        elif not stat.S_ISDIR(s.st_mode):raise SystemExit('Unexpected persistent object')
        out[str(p)]=r
print(json.dumps(out,sort_keys=True,indent=2))
PY
}
package_check() {
  python3 -IB - "$PLAN" "$HERE" "$ARCHIVE" "$REV" <<'PY'
import hashlib,json,pathlib,re,sys,tarfile
plan,here,archive,rev=sys.argv[1:];c=json.load(open(plan,encoding='utf-8'))
with open(archive,'rb') as f:assert hashlib.file_digest(f,'sha256').hexdigest()==c['archive']['sha256']
assert pathlib.Path(archive).stat().st_size==c['archive']['bytes']
with tarfile.open(archive,'r:gz') as t:
    members=t.getmembers();names=[m.name for m in members];assert len(names)==len(set(names))
    for m in members:
        p=pathlib.PurePosixPath(m.name)
        assert m.isfile() and not p.is_absolute() and p.as_posix()==m.name and '..' not in p.parts and '\\' not in m.name
        assert not any(ord(ch)<32 for ch in m.name)
        assert m.name in ['deployment-manifest.json','SHA256SUMS'] or m.name.startswith(('be/','fe/'))
    manifest_bytes=t.extractfile('deployment-manifest.json').read();m=json.loads(manifest_bytes);assert m['revision']==rev
    entries=m['files'];assert len({r['path'] for r in entries})==len(entries)
    assert set(names)=={r['path'] for r in entries}|{'deployment-manifest.json','SHA256SUMS'}
    checks={}
    for r in entries:
        assert r['path'].startswith(('be/','fe/'))
        with t.extractfile(r['path']) as f:assert hashlib.file_digest(f,'sha256').hexdigest()==r['sha256']
        assert t.getmember(r['path']).size==r['bytes'];checks[r['path']]=r['sha256']
    checks['deployment-manifest.json']=hashlib.sha256(manifest_bytes).hexdigest()
    sums=t.extractfile('SHA256SUMS').read()
    lines=sums.decode('utf-8').splitlines();parsed={}
    for line in lines:
        h,sep,n=line.partition('  ');assert sep and re.fullmatch('[a-f0-9]{64}',h) and n not in parsed;parsed[n]=h
    assert parsed==checks
    q=json.load(open(pathlib.Path(here)/c['qualificationReceipt']['serverRelativePath'],encoding='utf-8'))
    assert {r['path'][3:]:r['sha256'] for r in entries if r['path'].startswith('be/')}==q['backendPackageFiles']
    fe={r['path'][3:]:r['sha256'] for r in entries if r['path'].startswith('fe/')}
    assert len(fe)==c['expectedFrontendRawFileCount']+1 and {n:h for n,h in fe.items() if n!='deploy-revision.txt'}==q['frontendRawFiles']
    assert t.extractfile('fe/deploy-revision.txt').read()==(rev+'\n').encode()
    assert checks['be/PayPlanner.Api.dll']==c['expectedApiSha256']
    assert checks['be/PayPlanner.Api.Migrations.dll']==c['expectedMigrationsSha256']
    assert checks['be/AppReleases/releases.json']==q['activeReleaseJsonSha256']
    print(checks['deployment-manifest.json'],hashlib.sha256(sums).hexdigest(),sum(m.size for m in members))
PY
}
# Keep the candidate private across the two locked invocations. Never unpack
# from a reopened /tmp pathname using privileges or follow archive links.
prepare_stage() {
  python3 -IB - "$STAGE" "$ARCHIVE" "$ARCHIVE_SHA" "$RESERVE" <<'PY'
import hashlib,os,pathlib,shutil,stat,sys,tarfile
stage=pathlib.Path(sys.argv[1])
assert stage.resolve()==stage
anchor=stage.parent.parent.lstat()
assert stat.S_ISDIR(anchor.st_mode) and anchor.st_uid==os.geteuid() and not anchor.st_mode&0o022
stage.parent.mkdir(mode=0o700,exist_ok=True)
parent=stage.parent.lstat()
assert stat.S_ISDIR(parent.st_mode) and parent.st_uid==os.geteuid() and not parent.st_mode&0o022
stage.mkdir(mode=0o700)
with os.fdopen(os.open(sys.argv[2],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as raw:
    assert stat.S_ISREG(os.fstat(raw.fileno()).st_mode)
    assert hashlib.file_digest(raw,'sha256').hexdigest()==sys.argv[3]
    raw.seek(0)
    with tarfile.open(fileobj=raw,mode='r:gz') as package:
        members=package.getmembers()
        assert shutil.disk_usage(stage).free>=int(sys.argv[4])+sum(m.size+4096 for m in members)
        for m in members:
            p=pathlib.PurePosixPath(m.name)
            assert m.isfile() and not p.is_absolute() and p.as_posix()==m.name and '..' not in p.parts and '\\' not in m.name
            assert m.name in ('deployment-manifest.json','SHA256SUMS') or m.name.startswith(('be/','fe/'))
            target=stage/p
            target.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
            with package.extractfile(m) as src,target.open('xb') as out:
                shutil.copyfileobj(src,out)
    raw.seek(0)
    assert hashlib.file_digest(raw,'sha256').hexdigest()==sys.argv[3]
PY
}
verify_stage() {
  python3 -IB - "$STAGE" "$STAGE_PINS" "${1:-retain}" <<'PY'
import hashlib,json,os,pathlib,stat,sys
stage=pathlib.Path(sys.argv[1])
assert stage.resolve()==stage
def owned(info):
    assert info.st_uid==os.geteuid() and not info.st_mode&0o022
owned(stage.parent.parent.lstat())
owned(stage.parent.lstat())
owned(stage.lstat())
assert stat.S_IMODE(stage.lstat().st_mode)==0o700
manifest,sums,size=sys.argv[2].split()
assert size.isdecimal() and sys.argv[3] in ('retain','discard')
checked=[]
def read(path,keep=False):
    info=path.lstat()
    owned(info)
    assert stat.S_ISREG(info.st_mode) and info.st_nlink==1
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        assert os.fstat(f.fileno())==info
        data=f.read() if keep else None
        digest=hashlib.sha256(data).hexdigest() if keep else hashlib.file_digest(f,'sha256').hexdigest()
        after=os.fstat(f.fileno())
        assert os.path.samestat(after,info) and after.st_size==info.st_size and after.st_ctime_ns==info.st_ctime_ns
    return digest,data
digest,raw=read(stage/'deployment-manifest.json',True)
assert digest==manifest
expected={row['path']:row['sha256'] for row in json.loads(raw)['files']}
expected['SHA256SUMS']=sums
expected['deployment-manifest.json']=manifest
directories={p.as_posix() for name in expected for p in pathlib.PurePosixPath(name).parents if p.parts}
def walk(directory):
    for path in directory.iterdir():
        name=path.relative_to(stage).as_posix()
        info=path.lstat()
        if stat.S_ISDIR(info.st_mode):
            owned(info)
            directories.remove(name)
            walk(path)
        else:
            assert read(path)[0]==expected.pop(name)
        checked.append(path)
walk(stage)
assert not expected and not directories
# Only remove the exact ephemeral tree just verified. No globbing, no old
# stages, no recursive deletion of anything that appeared after the check.
if sys.argv[3]=='discard':
    for path in checked:
        if stat.S_ISDIR(path.lstat().st_mode):
            path.rmdir()
        else:
            path.unlink()
    stage.rmdir()
PY
}
installed_check() {
  python3 - "$STAGE/deployment-manifest.json" "$BE" "$FE" "$PUBLIC" "$BACKUP/backend.previous" <<'PY'
import hashlib,json,pathlib,sys
m=json.load(open(sys.argv[1],encoding='utf-8'));be,fe,public,old=map(pathlib.Path,sys.argv[2:])
def sha(p):
    with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
for root,prefix in [(be,'be/'),(fe,'fe/'),(public,'fe/')]:
    expected={r['path'][3:]:r['sha256'] for r in m['files'] if r['path'].startswith(prefix)}
    if prefix=='be/':
        for n in ['appsettings.json','appsettings.Production.json']:
            if (old/n).is_file():expected[n]=sha(old/n)
    assert not any(p.is_symlink() for p in root.rglob('*'))
    actual={p.relative_to(root).as_posix():sha(p) for p in root.rglob('*') if p.is_file()}
    assert actual==expected,'Installed package differs, including unexpected files'
PY
}
deployment_validation_marker() {
  python3 - "$VALIDATION_MARKER" "$REV" "$1" <<'PY'
import os,pathlib,stat,sys
p=pathlib.Path(sys.argv[1]);revision=sys.argv[2];action=sys.argv[3]
assert len(revision)==40 and all(c in '0123456789abcdef' for c in revision)
expected=(revision+'\n').encode('ascii')
if action=='create':
    fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|getattr(os,'O_NOFOLLOW',0),0o644)
    with os.fdopen(fd,'wb') as f:
        if hasattr(os,'fchmod'):os.fchmod(f.fileno(),0o644)
        f.write(expected);f.flush();os.fsync(f.fileno())
elif action=='clear':
    info=p.lstat()
    assert stat.S_ISREG(info.st_mode) and info.st_nlink==1 and p.read_bytes()==expected,'Validation marker ownership differs'
    p.unlink()
else:raise ValueError('Unknown validation marker action')
PY
}
history_check() {
  # The exact pinned helper owns canonical encoding/metadata semantics.
  local args=()
  case "$HISTORY_PROFILE" in
    legacy) ;;
    offsite-manual-20260922-v1) args+=("--$HISTORY_PROFILE") ;;
    *) return 1 ;;
  esac
  python3 "$HISTORY_PROOF" "$1" "${args[@]}" && cmp -s "$HERE/history-manifest.json" "$1"
}
public_check() {
  # Reuse the existing verifier HTTP/hash checks while the existing startup ERR/HUP HALT stays armed.
  python3 - "$PLAN" "$HERE" "$REV" "${1:-validation}" <<'PY'
import hashlib,json,pathlib,sys,urllib.request,urllib.parse
plan=json.load(open(sys.argv[1],encoding='utf-8'));here=pathlib.Path(sys.argv[2]);rev,mode=sys.argv[3:]
assert mode in ("validation","normal-health")
raw=(here/plan['qualificationReceipt']['serverRelativePath']).read_bytes()
assert hashlib.sha256(raw).hexdigest()==plan['qualificationReceipt']['sha256']
q=json.loads(raw);expected=q['frontendRawFiles'];assert len(expected)==plan['expectedFrontendRawFileCount']
def get(url):
 req=urllib.request.Request(url,headers={'Accept-Encoding':'identity','Cache-Control':'no-cache'})
 with urllib.request.urlopen(req,timeout=20) as response:
  assert response.status==200 and response.geturl()==url
  assert response.headers.get('Content-Encoding','identity')=='identity'
  return response.read(),response.headers
health_urls=['http://127.0.0.1:5080/api/health','https://api.elitpravo.com/api/health']
if mode=='normal-health':
 for url in health_urls:
  body,headers=get(url);assert json.loads(body)['status']=='ok'
  assert headers.get('X-PayPlanner-Startup-Validation') is None
 print(json.dumps({'status':'passed-public-normal-health','releaseSha':rev}))
 sys.exit(0)
for url in health_urls:
 body,_=get(url);assert json.loads(body)['status']=='ok'
for rel,digest in expected.items():
 path=pathlib.PurePosixPath(rel);assert not path.is_absolute() and '..' not in path.parts
 body,_=get('https://crm.elitpravo.com/'+urllib.parse.quote(rel,safe='/')+'?deployment='+rev)
 assert hashlib.sha256(body).hexdigest()==digest
body,headers=get('https://crm.elitpravo.com/')
assert hashlib.sha256(body).hexdigest()==expected['index.html'] and headers.get('Strict-Transport-Security')
body,_=get('https://crm.elitpravo.com/deploy-revision.txt?deployment='+rev);assert body==(rev+'\n').encode()
assert all(name in expected for name in ['payplanner-app-cache.js','payplanner-push-worker.js','payplanner-worker.js'])
print(json.dumps({'status':'passed-public-maps-health-readonly','publicRawAssetCount':len(expected),'workerCount':3,'releaseSha':rev}))
PY
}
prove_service_process() {
  local evidence="$1"
  systemctl show "$SERVICE" -p ActiveState -p SubState -p ExecMainStatus -p NRestarts -p MainPID > "$evidence"
  python3 - "$evidence" "$BE/PayPlanner.Api.dll" <<'PY'
import pathlib,sys
s=dict(line.rstrip('\n').split('=',1) for line in open(sys.argv[1],encoding='utf-8'))
assert (s['ActiveState'],s['SubState'],s['ExecMainStatus'],s['NRestarts'])==('active','running','0','0')
assert sys.argv[2].encode() in (pathlib.Path('/proc')/s['MainPID']/'cmdline').read_bytes()
PY
}

STOPPED=false
SWITCHED=false
STARTUP_ATTEMPTED=false
VALIDATION_MARKER_CREATED=false
NORMAL_RUNTIME_ATTEMPTED=false
CHECKPOINT=phase-entry
service_inactive() {
  [[ "$(systemctl show "$SERVICE" -p ActiveState --value)" == inactive ]] &&
  [[ "$(systemctl show "$SERVICE" -p MainPID --value)" == 0 ]]
}
wait_for_local_api() {
  local mode="$1"
  local body="$BACKUP/health-local.$mode.private.json"
  local headers="$BACKUP/health-local.$mode.headers.private.txt"
  local attempt
  validate_response() {
    python3 - "$body" "$headers" "$mode" <<'PY'
import json,pathlib,sys
body,headers,mode=sys.argv[1:]
assert mode in ('validation','normal')
assert json.loads(pathlib.Path(body).read_bytes())['status']=='ok'
lines=[line.partition(':') for line in pathlib.Path(headers).read_text(encoding='iso-8859-1').splitlines()]
values=[value.strip() for name,separator,value in lines if separator and name.lower()=='x-payplanner-startup-validation']
assert values==(['pending'] if mode=='validation' else []),'Unexpected startup validation mode'
PY
  }
  for attempt in $(seq 1 60); do
    if curl -fsS --max-time 5 http://127.0.0.1:5080/api/health -D "$headers" -o "$body"; then
      if [[ "$mode" == validation ]]; then
        validate_response
        return $?
      fi
      if validate_response; then return 0; fi
    fi
    sleep 2
  done
  return 1
}
measure_backup_size() {
  local db_bytes tree_kib history_kib unpacked_bytes
  db_bytes="$(sudo -n -u postgres psql -X -q -At -v ON_ERROR_STOP=1 -d payplanner -c "BEGIN READ ONLY; SELECT pg_database_size(current_database()); COMMIT;")"
  [[ "$db_bytes" =~ ^[0-9]+$ ]]
  tree_kib="$(du -sk "$BE" "$FE" "$PUBLIC" "$SHARED" | awk '{n += $1} END {printf "%.0f", n}')"
  [[ "$tree_kib" =~ ^[0-9]+$ ]]
  # Only the fully verified, separately retained off-VPS history is excluded.
  history_kib="$(du -sk "$HISTORY" | awk '{print $1}')"
  [[ "$history_kib" =~ ^[0-9]+$ && "$tree_kib" -ge "$history_kib" ]]
  tree_kib="$((tree_kib - history_kib))"
  unpacked_bytes="${STAGE_PINS##* }"
  [[ "$unpacked_bytes" =~ ^[0-9]+$ ]]
  need="$((RESERVE + db_bytes + tree_kib * 1024 + unpacked_bytes * 2))"
}
reserve_stopped_proofs() {
  local snapshot summary history
  snapshot="$(stat -c %s -- "$BACKUP/database-active.json" 2>/dev/null)" || return 1
  summary="$(stat -c %s -- "$BACKUP/database-active.json.summary.private.json" 2>/dev/null)" || return 1
  history="$(stat -c %s -- "$BACKUP/history-active.private.json" 2>/dev/null)" || return 1
  [[ "$snapshot" =~ ^[1-9][0-9]*$ && "$summary" =~ ^[1-9][0-9]*$ && "$history" =~ ^[1-9][0-9]*$ ]] || return 1
  # Pre-dump, post-dump and guarded restart DB proofs, two history proofs,
  # plus 32 MiB for manifests, checksums, allocation overhead and growth.
  need="$((need + 3 * (snapshot + summary) + 2 * history + 32 * 1024 * 1024))"
}
old_restart_if_safe() {
  local label="$1"
  [[ -f "$BACKUP/database-before.json" && -f "$BACKUP/preserved-before.private.json" ]] || return 1
  if service_inactive &&
     revision_is "$OLD" &&
     [[ "$(file_sha "$BE/PayPlanner.Api.dll")" == "$OLD_API_SHA" ]] &&
     [[ "$(file_sha "$BE/PayPlanner.Api.Migrations.dll")" == "$OLD_MIGRATIONS_SHA" ]] &&
     db_proof "$BACKUP/database-$label-stopped.json" &&
     same_db "$BACKUP/database-before.json" "$BACKUP/database-$label-stopped.json" &&
     preserved_tree "$BACKUP/preserved-$label.private.json" &&
     cmp -s "$BACKUP/preserved-before.private.json" "$BACKUP/preserved-$label.private.json"; then
    systemctl start "$SERVICE" &&
      wait_for_local_api normal &&
      systemctl is-active --quiet "$SERVICE" &&
      revision_is "$OLD"
  else
    printf '%s\n' 'Old service not restarted: inactive state, baseline or preserved configuration could not be confirmed.' >&2
    return 1
  fi
}
on_failure() {
  local result="$1"
  local reason="$2"
  local line="$3"
  # Do not recurse on cleanup errors or a second signal. Every critical action
  # below is explicitly conditional; failed preservation must leave manual work.
  trap - ERR
  trap '' INT TERM HUP
  set +e
  if [[ "$VALIDATION_MARKER_CREATED" == true && "$STARTUP_ATTEMPTED" == false ]]; then
    deployment_validation_marker clear || printf '%s\n' 'Retained validation marker requires recovery review.' >&2
  fi
  printf '%s\n' "FAILED ($reason): evidence retained; no database restore will run." >&2
  printf 'Deployment failure checkpoint: phase=%s check=%s line=%s exit=%s service_marked_stopped=%s switch_attempted=%s startup_attempted=%s\n' \
    "$PHASE" "$CHECKPOINT" "$line" "$result" "$STOPPED" "$SWITCHED" "$STARTUP_ATTEMPTED" >&2
  if [[ "$SWITCHED" == true && "$STARTUP_ATTEMPTED" == true ]]; then
    if systemctl stop "$SERVICE" && service_inactive; then
      if [[ "$NORMAL_RUNTIME_ATTEMPTED" == true && ! -e "$VALIDATION_MARKER" && ! -L "$VALIDATION_MARKER" ]]; then
        deployment_validation_marker create || printf '%s\n' 'Could not restore the validation marker; manual recovery required.' >&2
      fi
      printf '%s\n' 'Startup attempted: service stopped; retain current code/schema/evidence for manual recovery. No old-code restart or database restore.' >&2
    else
      printf '%s\n' 'Startup attempted: stop/inactive/MainPID=0 not confirmed; manual recovery required; no files or DB overwritten.' >&2
    fi
  elif [[ "$SWITCHED" == true ]]; then
    if systemctl stop "$SERVICE" && service_inactive; then
      if rsync -a --checksum --delete "$BACKUP/backend.previous/" "$BE/" &&
         rsync -a --checksum --delete "$BACKUP/frontend.previous/" "$FE/" &&
         rsync -a --checksum --delete "$BACKUP/public.previous/" "$PUBLIC/" &&
         cp -a "$BACKUP/REVISION.previous" "$APP/REVISION" &&
         cp -a "$BACKUP/dot-deploy-revision.previous" "$APP/.deploy-revision"; then
        old_restart_if_safe rollback || true
      else
        printf '%s\n' 'Rollback file restoration failed: service remains stopped for manual recovery.' >&2
      fi
    else
      printf '%s\n' 'Rollback not attempted: stop/inactive/MainPID=0 not confirmed; no live files overwritten.' >&2
    fi
    printf '%s\n' 'Manual service/data/rollback review required; changed data/configuration means no automatic restart.' >&2
  elif [[ "$STOPPED" == true ]]; then
    old_restart_if_safe aborted || true
  fi
  exit "$result"
}
trap 'on_failure "$?" ERR "$LINENO"' ERR
trap 'on_failure 130 INT "$LINENO"' INT
trap 'on_failure 143 TERM "$LINENO"' TERM
trap 'on_failure 129 HUP "$LINENO"' HUP

if [[ "$PHASE" == backup ]]; then
  CHECKPOINT=installed-revision
  revision_is "$OLD"
  CHECKPOINT=installed-binary-hashes
  [[ "$(file_sha "$BE/PayPlanner.Api.dll")" == "$OLD_API_SHA" ]]
  [[ "$(file_sha "$BE/PayPlanner.Api.Migrations.dll")" == "$OLD_MIGRATIONS_SHA" ]]
  CHECKPOINT=service-active
  systemctl is-active --quiet "$SERVICE"
  CHECKPOINT=backup-and-archive-paths
  [[ ! -e "$BACKUP" && ! -e "$STAGE" && ! -L "$STAGE" && -f "$ARCHIVE" && ! -L "$ARCHIVE" ]]
  CHECKPOINT=archive-integrity
  STAGE_PINS="$(trap - ERR; package_check)"
  CHECKPOINT=initial-disk-reserve
  space_at_least "$RESERVE"
  CHECKPOINT=prepare-stage
  prepare_stage
  CHECKPOINT=stage-before-stop
  verify_stage
  (cd "$STAGE" && sha256sum --check --strict --quiet SHA256SUMS)
  space_at_least "$RESERVE"
  CHECKPOINT=backup-evidence-directory
  mkdir -m 700 "$BACKUP"
  cp -a "$PLAN" "$BACKUP/backup-phase-plan.json"
  cp -a "$SELF" "$DB_PROOF" "$HISTORY_PROOF" "$STOPPED_PROOF" "$HERE/deploy-roadmap-candidate-review.json" "$HERE/deploy-roadmap-candidate-delta.json" "$HERE/history-manifest.json" "$HERE/history-offsite-verified.json" "$HERE/ci-qualification.json" "$BACKUP/"
  if [[ -f "$HERE/deploy-unified-review.json" ]]; then
    cp -a "$HERE/deploy-unified-review.json" "$HERE/deploy-unified-delta.json" "$BACKUP/"
  fi
  if [[ -f "$HERE/deploy-andrey-review.json" ]]; then
    cp -a "$HERE/deploy-andrey-review.json" "$HERE/deploy-andrey-delta.json" "$BACKUP/"
  fi
  if [[ -f "$HERE/deploy-case-workflow-review.json" ]]; then
    cp -a "$HERE/deploy-case-workflow-review.json" "$HERE/deploy-case-workflow-delta.json" "$BACKUP/"
  fi
  if [[ -f "$HERE/deploy-security-center-review.json" ]]; then
    cp -a "$HERE/deploy-security-center-review.json" "$HERE/deploy-security-center-delta.json" "$BACKUP/"
  fi
  if [[ "$CORRECTIONS" == 1 || "$OLD" == 2fe009004d292d253496d43e5c26f4a1fcf4e51e || "$OLD" == bc3cd01c42f7faad04bc706b9f3bdae9d46ef48c ||
        "$OLD" == f16aa96a8678ccfd26d3eb32d73b892d08f4aaa3 || "$OLD" == b752d13b82250e4b239ed9b6725599c66b047b45 ||
        "$OLD" == 37e99e9e806e6552cd51e7d9e8f6d6b7c7a6ca28 ||
        "$OLD" == b0a59b1017783ef6d1c476d269104786f44c1afd ||
        "$OLD" == 434d1b80e5c791fdbf1fd789387ec670185081d6 ||
        "$OLD" == 983558e1268d6ef7f2847816ef6f9b9c419f8f7a ||
        "$OLD" == 031ef6ea338655068d6154f867de41a10c3f0025 ||
        "$OLD" == 2d880c7316cbb1d9f0a9f3ffde5c1473a13ad282 ||
        "$OLD" == 4a61a7964925af997a764ebe4e2bb1d1b8afe981 ]]; then
    cp -a "$HERE/deploy-corrections-review.json" "$HERE/deploy-corrections-delta.json" "$BACKUP/"
  fi
  if [[ "$OLD" == 4a61a7964925af997a764ebe4e2bb1d1b8afe981 ]]; then
    cp -a "$HERE/deploy-invoice-receipts-review.json" "$HERE/deploy-invoice-receipts-delta.json" "$BACKUP/"
  fi
  CHECKPOINT=systemd-inputs
  systemctl show "$SERVICE" -p FragmentPath -p DropInPaths -p EnvironmentFiles > "$BACKUP/unit-inputs.private.txt"
  python3 - "$BACKUP/unit-inputs.private.txt" <<'PY'
import sys
s=dict(line.rstrip('\n').split('=',1) for line in open(sys.argv[1],encoding='utf-8'))
assert s['FragmentPath']=='/etc/systemd/system/payplanner.service','Review the actual unit backup path'
assert all(n.startswith('/etc/systemd/system/payplanner.service.d/') for n in s['DropInPaths'].split()),'Review an unlisted drop-in backup path'
assert '/opt/payplanner/shared/payplanner.env' in s['EnvironmentFiles'],'Review the effective production env-file path'
PY
  CHECKPOINT=active-history-proof
  history_check "$BACKUP/history-active.private.json"
  CHECKPOINT=active-database-proof
  db_proof "$BACKUP/database-active.json"
  # Refuse insufficient space while the current API still serves requests.
  # Recalculate after the write fence in case DB or file usage has grown.
  CHECKPOINT=active-disk-reserve
  measure_backup_size
  reserve_stopped_proofs
  space_at_least "$need"
  CHECKPOINT=stop-service
  systemctl stop "$SERVICE"
  STOPPED=true
  service_inactive
  CHECKPOINT=stopped-instance-proof
  preserved_tree "$BACKUP/preserved-before.private.json"
  CHECKPOINT=stopped-database-proof
  db_proof "$BACKUP/database-before.json"
  CHECKPOINT=stopped-history-proof
  history_check "$BACKUP/history-stopped.private.json"
  CHECKPOINT=measure-backup-size
  measure_backup_size
  CHECKPOINT=full-disk-reserve
  space_at_least "$need"
  CHECKPOINT=copy-application
  cp -a "$BE" "$BACKUP/backend.previous"
  cp -a "$FE" "$BACKUP/frontend.previous"
  cp -a "$PUBLIC" "$BACKUP/public.previous"
  cp -a "$APP/REVISION" "$BACKUP/REVISION.previous"
  cp -a "$APP/.deploy-revision" "$BACKUP/dot-deploy-revision.previous"
  CHECKPOINT=copy-preserved-instance
  tar --acls --xattrs --anchored --no-wildcards --exclude=opt/payplanner/shared/backups -cpf "$BACKUP/preserved-instance.tar" -C / opt/payplanner/shared
  [[ ! -e /etc/systemd/system/payplanner.service ]] || cp -a /etc/systemd/system/payplanner.service "$BACKUP/systemd-unit.previous"
  [[ ! -e /etc/systemd/system/payplanner.service.d ]] || cp -a /etc/systemd/system/payplanner.service.d "$BACKUP/systemd-drop-in.previous"
  CHECKPOINT=database-dump
  sudo -n -u postgres pg_dump --format=custom --no-owner --no-acl payplanner > "$BACKUP/database.dump"
  CHECKPOINT=database-dump-list
  pg_restore --list "$BACKUP/database.dump" > "$BACKUP/database.dump.list"
  [[ -s "$BACKUP/database.dump" && -s "$BACKUP/database.dump.list" ]]
  CHECKPOINT=post-dump-database-proof
  db_proof "$BACKUP/database-after-dump.json"
  same_db "$BACKUP/database-before.json" "$BACKUP/database-after-dump.json"
  CHECKPOINT=post-dump-instance-proof
  preserved_tree "$BACKUP/preserved-after-dump.private.json"
  cmp -s "$BACKUP/preserved-before.private.json" "$BACKUP/preserved-after-dump.private.json"
  CHECKPOINT=post-dump-history-proof
  history_check "$BACKUP/history-after-dump.private.json"
  CHECKPOINT=backup-checksums
  (cd "$BACKUP" && find . -type f ! -name BACKUP-SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > BACKUP-SHA256SUMS)
  CHECKPOINT=final-backup-disk-reserve
  space_at_least "$RESERVE"
  trap - ERR INT TERM HUP
  printf '%s\n' 'BACKUP_READY_SERVICE_STOPPED: verify the complete backup off VPS before authorising install.'
  exit 0
fi

CHECKPOINT=stopped-backup-directory
[[ -d "$BACKUP" && ! -L "$BACKUP" ]]
CHECKPOINT=service-inactive
service_inactive
STOPPED=true
CHECKPOINT=stopped-baseline
revision_is "$OLD"
[[ "$(file_sha "$BE/PayPlanner.Api.dll")" == "$OLD_API_SHA" ]]
[[ "$(file_sha "$BE/PayPlanner.Api.Migrations.dll")" == "$OLD_MIGRATIONS_SHA" ]]
CHECKPOINT=original-backup-plan
python3 - "$PLAN" "$BACKUP/backup-phase-plan.json" <<'PY'
import json,sys
a,b=(json.load(open(n,encoding='utf-8')) for n in sys.argv[1:])
for p in [a,b]:
    for n in ['phase','offsiteReceipt']:p.pop(n)
assert a==b,'Only phase/offsite receipt may change after the stopped backup'
PY
CHECKPOINT=stopped-backup-checksums
(cd "$BACKUP" && sha256sum --check --strict --quiet BACKUP-SHA256SUMS)
CHECKPOINT=pre-switch-database-proof
db_proof "$BACKUP/database-before-switch.json"
same_db "$BACKUP/database-before.json" "$BACKUP/database-before-switch.json"
CHECKPOINT=pre-switch-instance-proof
preserved_tree "$BACKUP/preserved-before-switch.private.json"
cmp -s "$BACKUP/preserved-before.private.json" "$BACKUP/preserved-before-switch.private.json"
if [[ "$PHASE" == abort ]]; then
  CHECKPOINT=guarded-restart
  old_restart_if_safe explicit-abort
  STOPPED=false
  trap - ERR INT TERM HUP
  printf '%s\n' 'ABORTED_BEFORE_SWITCH: original revision restarted; backup retained.'
  exit 0
fi
CHECKPOINT=offsite-receipt
python3 - "$PLAN" "$HERE" "$BACKUP" <<'PY'
import hashlib,json,pathlib,re,sys
c=json.load(open(sys.argv[1],encoding='utf-8'));here=pathlib.Path(sys.argv[2]);backup=pathlib.Path(sys.argv[3])
r=json.load(open(here/c['offsiteReceipt']['serverRelativePath'],encoding='utf-8'))
with (backup/'BACKUP-SHA256SUMS').open('rb') as f:h=hashlib.file_digest(f,'sha256').hexdigest()
assert r['rootAccepted'] is True and r['verifiedOutsideVps'] is True and r['releaseSha']==c['releaseSha']
assert r['backupServerPath']==str(backup) and r['backupManifestSha256']==h
assert r['allListedFilesCopied'] is True and r['allCopiedHashesMatched'] is True
assert r['offsitePgRestoreListExitCode']==0 and re.fullmatch('[a-f0-9]{64}',r['offsitePgRestoreListSha256'])
assert r['retainedForRecovery'] is True and r['localEvidenceIsCI'] is False
history=json.load(open(here/c['offsiteHistoryReceipt']['serverRelativePath'],encoding='utf-8'))
assert r['historyVerifiedOutsideVps'] is True
assert r['historyManifestSha256']==c['historyManifest']['sha256']==history['currentManifestSha256']
assert r['historyReceiptSchemaVersion']==2
assert r['offsiteHistoryReceiptSha256']==c['offsiteHistoryReceipt']['sha256']
PY
CHECKPOINT=archive-recheck
STAGE_PINS="$(trap - ERR; package_check)"
CHECKPOINT=install-disk-reserve
space_at_least "$RESERVE"
CHECKPOINT=pre-switch-history-proof
history_check "$BACKUP/history-before-live-switch.private.json"
CHECKPOINT=stage-before-switch
verify_stage
CHECKPOINT=application-switch
SWITCHED=true
rsync -a --checksum --delete "$STAGE/be/" "$BE/"
rsync -a --checksum --delete "$STAGE/fe/" "$FE/"
rsync -a --checksum --delete "$STAGE/fe/" "$PUBLIC/"
chown -R payplanner:payplanner "$BE" "$FE"
find "$BE" "$FE" -type d -exec chmod 750 {} +
find "$BE" "$FE" -type f -exec chmod 640 {} +
chown -R www-data:www-data "$PUBLIC"
find "$PUBLIC" -type d -exec chmod 755 {} +
find "$PUBLIC" -type f -exec chmod 644 {} +
# Instance settings keep their original bytes AND ownership/mode.
for name in appsettings.json appsettings.Production.json; do
  if [[ -f "$BACKUP/backend.previous/$name" ]]; then cp -a "$BACKUP/backend.previous/$name" "$BE/$name"; fi
done
printf '%s\n' "$REV" > "$APP/REVISION"
printf '%s\n' "$REV" > "$APP/.deploy-revision"
chown payplanner:payplanner "$APP/REVISION" "$APP/.deploy-revision"
chmod 640 "$APP/REVISION" "$APP/.deploy-revision"
CHECKPOINT=installed-files-proof
installed_check
preserved_tree "$BACKUP/preserved-installed-stopped.private.json"
cmp -s "$BACKUP/preserved-before.private.json" "$BACKUP/preserved-installed-stopped.private.json"
CHECKPOINT=installed-database-proof
db_proof "$BACKUP/database-installed-stopped.json"
same_db "$BACKUP/database-before.json" "$BACKUP/database-installed-stopped.json"
CHECKPOINT=startup-validation-marker
deployment_validation_marker create
VALIDATION_MARKER_CREATED=true
START_UTC="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
CHECKPOINT=start-service
STARTUP_ATTEMPTED=true
systemctl start "$SERVICE"
STOPPED=false
CHECKPOINT=local-api-health-validation
wait_for_local_api validation
CHECKPOINT=startup-database-proof
db_proof "$BACKUP/database-started.json"
same_db "$BACKUP/database-before.json" "$BACKUP/database-started.json" startup
CHECKPOINT=startup-instance-proof
preserved_tree "$BACKUP/preserved-started.private.json"
cmp -s "$BACKUP/preserved-before.private.json" "$BACKUP/preserved-started.private.json"
installed_check
revision_is "$REV"
CHECKPOINT=startup-validation-service-proof
prove_service_process "$BACKUP/service-validation.private.txt"
CHECKPOINT=startup-validation-journal
journalctl -u "$SERVICE" --since "$START_UTC" --no-pager -o short-iso > "$BACKUP/startup-validation-journal.private.log"
if grep -Eiq 'fail:|crit:|Unhandled exception' "$BACKUP/startup-validation-journal.private.log"; then
  printf '%s\n' 'Validation startup error detected: halt for review; no database restore.' >&2
  false
fi
CHECKPOINT=public-readiness
public_check
CHECKPOINT=clear-startup-validation-marker
NORMAL_RUNTIME_ATTEMPTED=true
deployment_validation_marker clear
VALIDATION_MARKER_CREATED=false
CHECKPOINT=local-api-health
wait_for_local_api normal
CHECKPOINT=startup-service-proof
prove_service_process "$BACKUP/service.private.txt"
validation_pid="$(sed -n 's/^MainPID=//p' "$BACKUP/service-validation.private.txt")"
normal_pid="$(sed -n 's/^MainPID=//p' "$BACKUP/service.private.txt")"
[[ "$validation_pid" =~ ^[1-9][0-9]*$ && "$validation_pid" == "$normal_pid" ]]
CHECKPOINT=public-normal-health
public_check normal-health
CHECKPOINT=startup-journal
journalctl -u "$SERVICE" --since "$START_UTC" --no-pager -o short-iso > "$BACKUP/startup-journal.private.log"
if grep -Eiq 'fail:|crit:|Unhandled exception' "$BACKUP/startup-journal.private.log"; then
  printf '%s\n' 'Startup error detected: halt for review; no database restore.' >&2
  false
fi
CHECKPOINT=final-install-disk-reserve
space_at_least "$RESERVE"
trap - ERR INT TERM HUP
# Recovery evidence and the old application live separately in BACKUP.
# Cleanup failure must never take a successfully validated service down.
if ! verify_stage discard; then
  printf '%s\n' 'Staging cleanup incomplete. Inspect the private stage before manual cleanup.' >&2
fi
printf '%s\n' 'INSTALLED_LOCAL_CHECKS_PASSED: existing public/assets/readiness and private startup review still required.'
printf '%s\n' 'Do not claim complete production delivery until those checks and offsite evidence are qualified.'

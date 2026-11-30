import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const env={PATH:process.env.PATH,GOOGLE_CLOUD_PROJECT:'commerce-fixture-123',GOOGLE_CLOUD_REGION:'europe-west2',CLOUD_RUN_SERVICE:'commerce-fixture',DEPLOYMENT_OWNER:'fixture',DEPLOYER_ACCOUNT:'fixture@example.invalid',RUNTIME_SERVICE_ACCOUNT:'runtime@commerce-fixture-123.iam.gserviceaccount.com',BUILD_SERVICE_ACCOUNT:'build@commerce-fixture-123.iam.gserviceaccount.com',CLOUD_SQL_INSTANCE:'commerce-fixture-123:europe-west2:fixture',APP_URL:'https://fixture.example.invalid',STORES_JSON:JSON.stringify([{id:'uk',name:'Fixture',domain:'fixture.myshopify.com',country:'GB',currency:'GBP'}]),SHOPIFY_SHOPS_ALLOWLIST:'fixture.myshopify.com',SHOPIFY_API_KEY:'fixture-client-id',SHOPIFY_API_SECRET_SECRET:'fixture-api-secret',DATABASE_URL_SECRET:'fixture-database',AUTH_SECRET_SECRET:'fixture-auth',ENCRYPTION_KEY_SECRET:'fixture-encryption',INTERNAL_TASK_SECRET_SECRET:'fixture-task',SHOPIFY_ADMIN_USER_IDS:'42'};
const run=(overrides={})=>spawnSync('bash',['deploy/deploy.sh','--dry-run'],{cwd:root,env:{...env,...overrides},encoding:'utf8'});
test('Cloud Run dry-run names the explicit target without invoking any cloud API',()=>{const result=run();assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/Dry run only; no gcloud requests were made/);assert.match(result.stdout,/commerce-fixture-123/);assert.match(result.stdout,/APP_MODE/);assert.match(result.stdout,/isolated-runtime-source/);});
test('deployment rejects IDs the server cannot load and missing administrator access',()=>{const badId=run({STORES_JSON:env.STORES_JSON.replace('"uk"','"eu_de"')});assert.notEqual(badId.status,0);const lockedOut=run({SHOPIFY_ADMIN_USER_IDS:''});assert.notEqual(lockedOut.status,0);assert.match(lockedOut.stderr,/no administrator can log in/);const shortWorker=run({REQUEST_TIMEOUT:'30'});assert.notEqual(shortWorker.status,0);assert.match(shortWorker.stderr,/120-900/);});
test('deployment carries the selected Shopify strategy and rejects an unknown mode',()=>{
  const legacy=run();assert.equal(legacy.status,0,legacy.stderr);assert.match(legacy.stdout,/SHOPIFY_AUTH_MODE=oauth/);
  const organization=run({SHOPIFY_AUTH_MODE:'client_credentials'});assert.equal(organization.status,0,organization.stderr);assert.match(organization.stdout,/SHOPIFY_AUTH_MODE=client_credentials/);
  const invalid=run({SHOPIFY_AUTH_MODE:'unsupported'});assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/SHOPIFY_AUTH_MODE/);
});

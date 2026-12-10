import { validateDeploymentRuntimeMetadata } from './deployment-runtime-metadata.mjs';
import { resolveDeploymentEnvironment } from './deployment-environment.mjs';
import { evaluateOutgoingEmailRecipientEligibility, evaluateStagingCandidateOtpRecipientEligibility, normalizedEmail } from './environment-policy-rules.mjs';

// Owner-reviewed service bindings. These identify configuration matches, not
// cryptographic Render attestation. Never construct bindings from a request/env.
const bindings=Object.freeze([
 Object.freeze({serviceId:'srv-d8s6ovvavr4c73fctksg',identitySource:'render',workloadType:'web',repository:'Zentric-Analytics/Zentricanalytics.com',branch:'dev',environment:'staging',configuredOrigin:'https://staging.zentricanalytics.com'}),
 Object.freeze({serviceId:'srv-d8s89fbeo5us73e7ljk0',identitySource:'render',workloadType:'web',repository:'Zentric-Analytics/Zentricanalytics.com',branch:'main',environment:'production',configuredOrigin:'https://www.zentricanalytics.com'}),
]);
const blocked=reasonCode=>Object.freeze({decision:'CONFIGURATION_BLOCKED',reasonCode});
/** Injected server process configuration only. HTTP host/headers/cookies are never inputs. */
function resolveEmailRuntime(env){
 if(!env||typeof env!=='object')return blocked('INVALID_PROCESS_CONFIGURATION');
 const protectedIdentity=Boolean(env.RENDER||env.RENDER_SERVICE_ID||env.RENDER_GIT_REPO_SLUG);
 if(!protectedIdentity){
  if(['test','development'].includes(env.NODE_ENV))return Object.freeze({decision:'SIMULATED',reasonCode:'LOCAL_NO_PROVIDER_AUTHORITY'});
  return blocked('RUNTIME_IDENTITY_REQUIRED');
 }
 if(env.RENDER!=='true'||!['true','false'].includes(env.IS_PULL_REQUEST))return blocked('EXPLICIT_RENDER_PREVIEW_CLASSIFICATION_REQUIRED');
 const checked=validateDeploymentRuntimeMetadata({executionKind:'render',identitySource:'render',serviceId:env.RENDER_SERVICE_ID,workloadType:env.RENDER_SERVICE_TYPE,repository:env.RENDER_GIT_REPO_SLUG,branch:env.RENDER_GIT_BRANCH,environment:env.APP_ENV,configuredOrigin:env.APPLICATION_BASE_URL,isPreview:env.IS_PULL_REQUEST==='true'});
 if(checked.status!=='VALIDATED')return blocked(checked.reasonCode);
 const resolution=resolveDeploymentEnvironment(checked.metadata,bindings,checked.executionContext);
 if(resolution.status==='UNVERIFIED')return blocked(resolution.reasonCode);
 if(resolution.workloadType!=='web')return blocked('WORKLOAD_NOT_PERMITTED');
 return {resolution};
}

export function evaluateRuntimeEmailPolicy(env,recipient){
 const runtime=resolveEmailRuntime(env);
 if(!runtime.resolution)return runtime;
 const {resolution}=runtime;
 let allowlist;
 if(resolution.environment==='staging'){
  try{allowlist=JSON.parse(env.STAGING_EMAIL_RECIPIENT_ALLOWLIST);}catch{return blocked('INVALID_STAGING_RECIPIENT_ALLOWLIST');}
 }
 const eligible=evaluateOutgoingEmailRecipientEligibility(resolution,recipient,allowlist);
 return Object.freeze({decision:eligible.eligible?'ALLOW':eligible.reasonCode==='STAGING_RECIPIENT_NOT_ALLOWLISTED'?'HOLD':eligible.reasonCode==='INVALID_EMAIL_ADDRESS'?'INVALID_RECIPIENT':'CONFIGURATION_BLOCKED',reasonCode:eligible.reasonCode});
}

function scopedRecruitmentConfiguration(env){
 return env.STAGING_RECRUITMENT_EMAIL_ENABLED==='true' &&
  env.HR_STAGING_RELEASE_PHASE==='shared-default' && env.HR_WORKERS_ENABLED==='false' &&
  !env.HR_STAGING_INTAKE_FIXTURE && env.EMAIL_PROVIDER==='resend' && Boolean(env.RESEND_API_KEY?.trim());
}

/** Call only for a server-authorized recruitment event or a newly marked outbox row. */
export function evaluateRecruitmentEmailPolicy(env,recipient){
 const runtime=resolveEmailRuntime(env);
 if(runtime.resolution?.environment!=='staging' || env.STAGING_RECRUITMENT_EMAIL_ENABLED!=='true')
  return evaluateRuntimeEmailPolicy(env,recipient);
 if(!scopedRecruitmentConfiguration(env))return blocked('STAGING_RECRUITMENT_EMAIL_CONFIGURATION_REQUIRED');
 const address=normalizedEmail(recipient);
 if(!address || address.endsWith('.invalid'))return Object.freeze({decision:'INVALID_RECIPIENT',reasonCode:'INVALID_EMAIL_ADDRESS'});
 return Object.freeze({decision:'ALLOW',reasonCode:'STAGING_RECRUITMENT_RECIPIENT_ELIGIBLE'});
}

export function inspectStagingEmailConfiguration(env){
 if(env.EMAIL_PROVIDER==='console' && env.STAGING_RECRUITMENT_EMAIL_ENABLED!=='true')return {mode:'console',reasonCode:null};
 if(env.EMAIL_PROVIDER!=='resend'||!env.RESEND_API_KEY?.trim())
  return {mode:null,reasonCode:'EMAIL_PROVIDER_CONFIGURATION_REQUIRED'};
 const runtime=resolveEmailRuntime(env);
 if(runtime.resolution?.environment!=='staging')return {mode:null,reasonCode:'STAGING_EMAIL_IDENTITY_REQUIRED'};
 const recruitment=env.STAGING_RECRUITMENT_EMAIL_ENABLED==='true';
 if(recruitment && !scopedRecruitmentConfiguration(env))
  return {mode:null,reasonCode:'STAGING_RECRUITMENT_EMAIL_CONFIGURATION_REQUIRED'};
 if(env.STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS==='true' && !permitsOpenStagingCandidateOtpDelivery(env))
  return {mode:null,reasonCode:'STAGING_OPEN_OTP_CONFIGURATION_REQUIRED'};
 let recipients;
 try{recipients=JSON.parse(env.STAGING_EMAIL_RECIPIENT_ALLOWLIST);}catch{return {mode:null,reasonCode:'INVALID_STAGING_RECIPIENT_ALLOWLIST'};}
 if(!Array.isArray(recipients) || (!recipients.length && !recruitment) ||
  recipients.some(value=>!normalizedEmail(value) || normalizedEmail(value).endsWith('.invalid'))){
  return {mode:null,reasonCode:'INVALID_STAGING_RECIPIENT_ALLOWLIST'};
 }
 for(const category of ['CAREERS','OFFERS','HR','ACCOUNTS']){
  for(const prefix of ['EMAIL_FROM_','EMAIL_REPLY_TO_']){
   const value=env[prefix+category];
   if(value!==undefined && !normalizedEmail(value)?.endsWith('@zentricanalytics.com'))
    return {mode:null,reasonCode:'INVALID_STAGING_EMAIL_SENDER'};
  }
 }
 return {mode:recruitment?(recipients.length?'recruitment-and-allowlist':'recruitment-only'):'allowlist',reasonCode:null};
}

/** Explicit opt-in to fresh candidate OTP messages, on the exact staging
 * web service only. This is never authority for general or queued email. */
export function permitsOpenStagingCandidateOtpDelivery(env){
 if(!env || env.STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS!=='true' ||
    env.HR_STAGING_RELEASE_PHASE!=='shared-default' || env.HR_WORKERS_ENABLED!=='false' ||
    env.HR_STAGING_INTAKE_FIXTURE || env.EMAIL_PROVIDER!=='resend' ||
    !env.RESEND_API_KEY?.trim() || (env.AUTH_SECRET?.length??0)<32)return false;
 const runtime=resolveEmailRuntime(env);
 return runtime.resolution?.status==='VERIFIED_STAGING';
}

/** Only the candidate OTP request, proof and session paths use this rule.
 * Without the explicit flag, retain the existing allowlisted behavior. */
export function evaluateCandidateEmailOtpPolicy(env,recipient){
 const runtime=resolveEmailRuntime(env);
 if(!runtime.resolution || runtime.resolution.status!=='VERIFIED_STAGING')
  return blocked('STAGING_OTP_ONLY');
 const eligibility=evaluateStagingCandidateOtpRecipientEligibility(runtime.resolution,recipient);
 if(!eligibility.eligible)return Object.freeze({decision:'INVALID_RECIPIENT',reasonCode:eligibility.reasonCode});
 if(env.EMAIL_PROVIDER!=='resend'||!env.RESEND_API_KEY?.trim()||(env.AUTH_SECRET?.length??0)<32)
  return blocked('STAGING_OTP_CONFIGURATION_REQUIRED');
 if(env.STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS!=='true')return evaluateRuntimeEmailPolicy(env,recipient);
 if(!permitsOpenStagingCandidateOtpDelivery(env))return blocked('STAGING_OPEN_OTP_CONFIGURATION_REQUIRED');
 return Object.freeze({decision:'ALLOW',reasonCode:eligibility.reasonCode});
}

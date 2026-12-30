#!/usr/bin/env python3
"""Manage only the Canadian ACB add-on through Wealthfolio's official API.
Use --action check (default) for a read-only preflight. No transaction writes.
"""
import ipaddress
import argparse,base64,datetime,hashlib,json,os,pathlib,stat,sys,urllib.request,urllib.parse,zipfile
ADDON='canadian-acb-addon';VERSION='0.3.0-ac.4';SHA='8675cf504a601cf403d50445a96c18a3cba799e5e4f36a7d5c24b7dc692d9e18'
KEYS=['config','tax-facts-v1','tax-facts-previous','settings-before-change','settings-change-pending']
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args,**kwargs):return None

def package(path,expected=None):
 data=pathlib.Path(path).read_bytes()
 if expected and hashlib.sha256(data).hexdigest()!=expected:raise ValueError('ZIP checksum mismatch')
 with zipfile.ZipFile(path) as z:
  for item in z.infolist():
   q=pathlib.PurePosixPath(item.filename)
   if q.is_absolute() or '..' in q.parts or '\\' in item.filename or stat.S_ISLNK(item.external_attr>>16):raise ValueError('Unsafe ZIP member')
  m=json.loads(z.read('manifest.json'))
  if m['id']!=ADDON or (expected and m['version']!=VERSION):raise ValueError('Wrong add-on identity/version')
  if not {'manifest.json','dist/addon.js','LICENSE'}<=set(z.namelist()):raise ValueError('Incomplete package')
 return data,m

def main():
 a=argparse.ArgumentParser(description=__doc__)
 a.add_argument('--url',required=True,help='Exact Wealthfolio origin; no credentials in URL')
 a.add_argument('--zip',required=True,help='Verified candidate ZIP')
 a.add_argument('--action',choices=['check','install','disable','remove'],default='check')
 a.add_argument('--cookie-file',help='Optional protected file with the authorized session Cookie header value; never printed')
 a.add_argument('--previous-zip',help='Required when replacing/removing an installed version; retain exact prior package')
 a.add_argument('--recovery-dir',help='New private directory for DB/settings recovery before any change')
 args=a.parse_args();payload,manifest=package(args.zip,SHA)
 origin=urllib.parse.urlsplit(args.url)
 if origin.scheme not in ('http','https') or not origin.hostname or origin.username or origin.password or origin.query or origin.fragment or origin.path not in ('','/'):
  raise ValueError('Specify only an exact HTTP(S) origin')
 if args.cookie_file and origin.scheme=='http':
  try:loopback=ipaddress.ip_address(origin.hostname).is_loopback
  except ValueError:loopback=False
  if not loopback:raise ValueError('Authenticated remote requests require HTTPS; HTTP is limited to literal loopback addresses')
 headers={'Content-Type':'application/json'}
 if args.cookie_file:
  cp=pathlib.Path(args.cookie_file)
  if os.name=='posix' and cp.stat().st_mode&0o077:raise ValueError('Session cookie file must be mode 0600')
  cookie=cp.read_text().strip()
  if '\n' in cookie or '\r' in cookie:raise ValueError('Invalid Cookie header')
  headers['Cookie']=cookie
 opener=urllib.request.build_opener(NoRedirect())
 def api(path,body=None,method=None,raw=False):
  req=urllib.request.Request(args.url.rstrip('/')+'/api/v1/'+path,data=json.dumps(body).encode() if body is not None else None,headers=headers,method=method)
  with opener.open(req,timeout=60) as response:data=response.read()
  return data if raw else (json.loads(data) if data else None)
 def installed():
  return next((r['metadata'] for r in api('addons/installed') if r['metadata']['id']==ADDON),None)
 def ledger():
  rows=api('activities/search',{'page':0,'pageSize':10000,'sort':{'id':'date','desc':False}})['data']
  if len(rows)>=10000:raise ValueError('This helper requires a bounded capture below 10000 rows')
  keys=['id','accountId','assetId','activityType','subtype','status','date','quantity','unitPrice','currency','fee','tax','amount','comment','fxRate','createdAt','updatedAt','sourceSystem','sourceRecordId','sourceGroupId','idempotencyKey','importRunId','isUserModified','metadata']
  return [{k:r.get(k) for k in keys} for r in sorted(rows,key=lambda r:r['id'])]
 info=api('app/info')
 if info['version']!='3.14.1':raise ValueError('Host version differs from the qualified 3.14.1')
 before=ledger();prior=installed();action='check' if os.environ.get('CHECK_ONLY')=='1' else args.action
 if action=='check':
  print(json.dumps({'host':info['version'],'candidate':manifest['version'],'activityCount':len(before),'installedVersion':prior.get('version') if prior else None,'changed':False}));return
 if not args.recovery_dir:raise ValueError('--recovery-dir is required for any change')
 if action in ('disable','remove') and not prior:raise ValueError('Add-on is not installed')
 prior_bytes=None
 if prior and action in ('install','remove'):
  if not args.previous_zip:raise ValueError('Retain and supply the previous ZIP before replacement/removal')
  prior_bytes,pm=package(args.previous_zip)
  if pm['version']!=prior['version']:raise ValueError('Previous ZIP does not match installed version')
 recovery=pathlib.Path(args.recovery_dir);recovery.mkdir(mode=0o700,parents=False,exist_ok=False)
 def save(name,data):
  target=recovery/name
  with open(target,'xb') as f:os.chmod(target,0o600);f.write(data)
  if target.read_bytes()!=data:raise RuntimeError('Recovery readback failed')
 save('activities-before.json',json.dumps(before,sort_keys=True).encode())
 saved={key:api('addons/storage/'+ADDON+'/'+key) for key in KEYS} if prior else {}
 save('addon-storage.json',json.dumps(saved).encode())
 save('prior-metadata.json',json.dumps(prior).encode())
 if prior_bytes:save('previous.zip',prior_bytes)
 backup=api('utilities/database/backup',{})
 raw=api('utilities/database/backups/'+urllib.parse.quote(backup['filename'],safe='')+'/download',raw=True)
 if raw[:16]!=b'SQLite format 3\x00':raise RuntimeError('Downloaded backup is not an unencrypted SQLite database; inspect separately')
 save('wealthfolio-before.db',raw)
 changed=False
 def install(data):return api('addons/install-zip',{'zipDataB64':base64.b64encode(data).decode(),'enableAfterInstall':True,'approvedNetworkHosts':[]})
 def restore_prior():
  if prior:
   if prior_bytes:install(prior_bytes)
   for key,value in saved.items():
    if value is not None:
     api('addons/storage/'+ADDON+'/'+key,{'value':value},'PUT')
     if api('addons/storage/'+ADDON+'/'+key)!=value:raise RuntimeError('Rollback settings readback failed')
   api('addons/toggle',{'addonId':ADDON,'enabled':prior['enabled']})
  elif installed():api('addons/'+ADDON,method='DELETE')
 try:
  changed=True
  if action=='install':install(payload)
  elif action=='disable':api('addons/toggle',{'addonId':ADDON,'enabled':False})
  else:api('addons/'+ADDON,method='DELETE')
  current=installed()
  if action=='install' and (not current or current['version']!=VERSION or not current['enabled']):raise RuntimeError('Installation readback failed')
  if action=='disable' and (not current or current['enabled']):raise RuntimeError('Disable readback failed')
  if action=='remove' and current:raise RuntimeError('Removal readback failed')
  if ledger()!=before:raise RuntimeError('Activity comparison failed; do not restore the entire database automatically')
 except Exception:
  if changed:
   restore_prior()
   save('rollback-readback.json',json.dumps({'installed':installed(),'activitiesUnchanged':ledger()==before}).encode())
  raise
 save('receipt.json',json.dumps({'action':action,'version':VERSION,'activityCount':len(before),'activitiesUnchanged':True,'installed':current},indent=2).encode())
 print(json.dumps({'action':action,'activityCount':len(before),'activitiesUnchanged':True,'recoverySaved':True,'next':'Open Canadian Tax, restore private settings through Evidence if needed, inspect Checks and one known sale/position.'}))
if __name__=='__main__':
 try:main()
 except Exception as exc:
  print('Operation stopped: '+str(exc),file=sys.stderr);sys.exit(1)

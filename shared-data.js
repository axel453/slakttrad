(function(){
  const config = window.FAMILY_ARCHIVE_CONFIG || {};
  const state = {client:null,user:null,profile:null,connected:false,passwordRecovery:false,lastSnapshotAt:0,refreshPromise:null,authVersion:0,lastSnapshot:null};

  function configured(){
    return Boolean(config.supabaseUrl && config.supabasePublishableKey && window.supabase?.createClient);
  }
  function emit(name, detail){ document.dispatchEvent(new CustomEvent(name,{detail})); }
  function contentFromRow(row){ return {...(row.content || {}), name:row.name, slug:row.slug}; }
  function uniqueNames(values, primaryName=''){
    const primaryKey = String(primaryName || '').trim().toLocaleLowerCase('sv');
    const seen = new Set();
    return values.flatMap(value=>Array.isArray(value) ? value : [value]).map(value=>String(value || '').trim()).filter(value=>{
      const key = value.toLocaleLowerCase('sv');
      if(!key || key === primaryKey || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  function personAliases(row){
    const explicit = Array.isArray(row.content?.aliases) ? row.content.aliases : [];
    return uniqueNames(explicit.length ? explicit : [row.alt_name || row.content?.alt || ''], row.name);
  }

  async function loadSnapshot(){
    if(!state.client) return null;
    const authVersion = state.authVersion;
    const activityRequest = typeof state.client.rpc === 'function'
      ? state.client.rpc('get_public_archive_activity',{p_limit:12})
      : Promise.resolve({data:[],error:{code:'42883'}});
    const [peopleResult, placesResult, unitsResult, tombstonesResult, activityResult] = await Promise.all([
      state.client.from('people').select('id,name,slug,alt_name,branch,is_direct,is_living,visibility,content'),
      state.client.from('places').select('id,name,slug,area,latitude,longitude,visibility,content'),
      state.client.from('family_units').select('id,generation,branch,person_ids,child_unit_ids,content'),
      state.client.from('archive_tombstones').select('entity_type,entity_id'),
      activityRequest
    ]);
    const error = peopleResult.error || placesResult.error || unitsResult.error;
    if(authVersion !== state.authVersion) return null;
    if(error) throw error;
    return {
      people:Object.fromEntries((peopleResult.data || []).map(row=>{
        const aliases = personAliases(row);
        return [row.id,{
          ...contentFromRow(row), aliases, alt:aliases.join(' / '), branch:row.branch,
          direct:row.is_direct, isLiving:row.is_living, visibility:row.visibility
        }];
      })),
      places:(placesResult.data || []).map(row=>({
        ...contentFromRow(row), id:row.id, area:row.area || row.content?.area || '',
        lat:row.latitude ?? null, lng:row.longitude ?? null,
        visibility:row.visibility
      })),
      units:(unitsResult.data || []).map(row=>({
        ...(row.content || {}), id:row.id, gen:row.generation, branch:row.branch,
        persons:row.person_ids || [], children:row.child_unit_ids || []
      })),
      deleted:{
        people:(tombstonesResult.data || []).filter(row=>row.entity_type === 'person').map(row=>row.entity_id),
        places:(tombstonesResult.data || []).filter(row=>row.entity_type === 'place').map(row=>row.entity_id)
      },
      deletionSupported:!tombstonesResult.error,
      activity:activityResult.error ? [] : (activityResult.data || []),
      activitySupported:!activityResult.error
    };
  }

  async function refreshSnapshot(){
    if(!state.client) return null;
    if(state.refreshPromise) return state.refreshPromise;
    const authVersion = state.authVersion;
    const pending = loadSnapshot().then(snapshot=>{
      if(!snapshot || authVersion !== state.authVersion) return null;
      state.connected = true;
      state.lastSnapshotAt = Date.now();
      state.lastSnapshot = snapshot;
      emit('family-data-ready',snapshot);
      return snapshot;
    }).finally(()=>{ if(state.refreshPromise === pending) state.refreshPromise = null; });
    state.refreshPromise = pending;
    return state.refreshPromise;
  }

  function refreshWhenActive(){
    if(document.visibilityState === 'hidden' || Date.now() - state.lastSnapshotAt < 5000) return;
    refreshSnapshot().catch(error=>{
      emit('family-data-status',{mode:'error',message:'Kunde inte uppdatera familjearkivet',error});
    });
  }

  async function refreshProfile(){
    if(!state.user){ state.profile = null; return; }
    const user = state.user, authVersion = state.authVersion;
    const {data} = await state.client.from('profiles').select('display_name,email,role').eq('id',user.id).maybeSingle();
    if(authVersion === state.authVersion) state.profile = data || {display_name:user.email,role:'contributor'};
  }

  function handleAuthChange(authEvent, session){
    const nextUser = session?.user || null;
    const changedUser = state.user?.id !== nextUser?.id || authEvent === 'SIGNED_OUT';
    state.user = nextUser;
    if(authEvent === 'PASSWORD_RECOVERY') state.passwordRecovery = true;
    if(authEvent === 'SIGNED_OUT') state.passwordRecovery = false;
    if(changedUser){
      state.authVersion++;
      state.profile = null;
      state.refreshPromise = null;
      state.lastSnapshotAt = 0;
      const previous = state.lastSnapshot;
      if(previous){
        state.lastSnapshot = {
          ...previous,
          people:Object.fromEntries(Object.entries(previous.people).filter(([,person])=>person.visibility === 'public')),
          places:previous.places.filter(place=>place.visibility === 'public'),
          units:[]
        };
      }
    }
    const authVersion = state.authVersion;
    // Supabase holds its auth lock during this callback. Defer all database work.
    setTimeout(async ()=>{
      if(authVersion !== state.authVersion) return;
      if(changedUser){
        emit('family-auth-change',status());
        if(state.lastSnapshot) emit('family-data-ready',state.lastSnapshot);
      }
      try{
        await refreshProfile();
        if(authVersion !== state.authVersion) return;
        emit('family-auth-change',status());
        if(changedUser || ['SIGNED_IN','USER_UPDATED'].includes(authEvent)) await refreshSnapshot();
      }catch(error){
        emit('family-data-status',{mode:'error',message:'Kunde inte uppdatera familjearkivet',error});
      }
    },0);
  }

  async function init(){
    if(!configured()){
      emit('family-data-status',{mode:'local',message:'Lokalt läge'});
      return;
    }
    state.client = window.supabase.createClient(config.supabaseUrl, config.supabasePublishableKey);
    const {data:{session}} = await state.client.auth.getSession();
    state.user = session?.user || null;
    await refreshProfile();
    state.client.auth.onAuthStateChange(handleAuthChange);
    try{
      await refreshSnapshot();
      emit('family-data-status',{mode:'shared',message:'Ansluten till familjearkivet'});
    }catch(error){
      emit('family-data-status',{mode:'error',message:'Kunde inte läsa familjearkivet',error});
    }
    emit('family-auth-change',status());
    window.addEventListener('focus',refreshWhenActive);
    window.addEventListener('pageshow',refreshWhenActive);
    document.addEventListener('visibilitychange',refreshWhenActive);
  }

  function status(){
    return {configured:configured(),connected:state.connected,user:state.user,profile:state.profile,passwordRecovery:state.passwordRecovery};
  }
  async function signInWithPassword(email,password){
    if(!state.client) throw new Error('Databasen är inte ansluten ännu.');
    const {error} = await state.client.auth.signInWithPassword({email,password});
    if(error) throw new Error('Fel användarnamn eller lösenord.');
  }
  async function sendPasswordReset(email){
    if(!state.client) throw new Error('Databasen är inte ansluten ännu.');
    const redirectTo = location.protocol === 'file:' ? undefined : `${location.origin}/admin/`;
    const options = redirectTo ? {redirectTo} : {};
    const {error} = await state.client.auth.resetPasswordForEmail(email,options);
    if(error) throw error;
  }
  async function updatePassword(password){
    if(!state.client || !state.user) throw new Error('Länken är inte längre giltig. Begär en ny återställningslänk.');
    const {error} = await state.client.auth.updateUser({password});
    if(error) throw error;
    state.passwordRecovery = false;
    emit('family-auth-change',status());
  }
  async function sendMagicLink(email){
    if(!state.client) throw new Error('Databasen är inte ansluten ännu.');
    const redirectTo = location.protocol === 'file:' ? undefined : `${location.origin}${location.pathname}`;
    const {error} = await state.client.auth.signInWithOtp({email,options:redirectTo ? {emailRedirectTo:redirectTo} : {}});
    if(error) throw error;
  }
  async function signOut(){ if(state.client) await state.client.auth.signOut(); }

  function safeMediaName(name){
    const parts = String(name || 'bild.jpg').split('.');
    const extension = parts.length > 1 ? `.${parts.pop().toLowerCase()}` : '';
    const stem = parts.join('.').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'') || 'bild';
    return `${stem}${extension}`;
  }

  async function optimizePublicImage(file,{maxDimension=2200,quality=.84}={}){
    if(file.size < 500 * 1024) return file;
    let source,width,height,cleanup=()=>{};
    try{
      if('createImageBitmap' in window){
        source=await createImageBitmap(file,{imageOrientation:'from-image'});
        width=source.width;height=source.height;cleanup=()=>source.close?.();
      }else{
        const url=URL.createObjectURL(file);
        source=await new Promise((resolve,reject)=>{
          const image=new Image();image.onload=()=>resolve(image);image.onerror=reject;image.src=url;
        });
        width=source.naturalWidth;height=source.naturalHeight;cleanup=()=>URL.revokeObjectURL(url);
      }
      const scale=Math.min(1,maxDimension/Math.max(width,height));
      if(scale === 1 && file.size < 1200 * 1024){ cleanup(); return file; }
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(width*scale));
      canvas.height=Math.max(1,Math.round(height*scale));
      canvas.getContext('2d',{alpha:true}).drawImage(source,0,0,canvas.width,canvas.height);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',quality));
      cleanup();
      if(!blob || blob.size >= file.size) return file;
      const stem=safeMediaName(file.name).replace(/\.[^.]+$/,'');
      return new File([blob],`${stem}.webp`,{type:'image/webp',lastModified:file.lastModified});
    }catch(error){
      cleanup();
      return file;
    }
  }

  async function uploadPublicImage(file, entityType, entityId, caption='', options={}){
    if(!state.client || !state.user) throw new Error('Du behöver logga in först.');
    if(!['editor','admin'].includes(state.profile?.role)) throw new Error('En redaktör behöver ladda upp bilder till galleriet.');
    if(!file || !['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('Välj en bild i JPG-, PNG- eller WebP-format.');
    if(file.size > 15 * 1024 * 1024) throw new Error('Bilden får vara högst 15 MB.');
    if(!['person','place'].includes(entityType) || !entityId) throw new Error('Bilden behöver kopplas till en person eller gård.');
    const uploadFile=await optimizePublicImage(file,options);
    const token = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const path = `${state.user.id}/${entityType}/${entityId}/${token}-${safeMediaName(uploadFile.name)}`;
    const bucket = state.client.storage.from('family-public-media');
    const {error:uploadError} = await bucket.upload(path,uploadFile,{cacheControl:'31536000',upsert:false,contentType:uploadFile.type});
    if(uploadError) throw uploadError;
    const {data:urlData} = bucket.getPublicUrl(path);
    const publishesDirectly=state.profile?.role === 'admin';
    const mediaRow = {
      storage_path:`family-public-media/${path}`,caption:caption || null,visibility:publishesDirectly?'public':'private',publish_status:publishesDirectly?'published':'draft',uploaded_by:state.user.id,
      ...(entityType === 'person' ? {person_id:entityId} : {place_id:entityId})
    };
    const {error:metadataError} = await state.client.from('media').insert(mediaRow);
    if(metadataError){
      await bucket.remove([path]);
      throw metadataError;
    }
    return {src:urlData.publicUrl,caption:caption || '',storagePath:mediaRow.storage_path};
  }

  const contributionFileTypes = ['image/jpeg','image/png','image/webp','image/heic','application/pdf'];
  function contributionMigrationMissing(error){
    return ['42P01','PGRST205','PGRST204'].includes(error?.code) || /family_contributions|family-contributions|bucket not found/i.test(error?.message || '');
  }
  async function uploadContributionFile(file){
    if(!state.client) throw new Error('Familjearkivet är inte anslutet ännu.');
    if(!file || !contributionFileTypes.includes(file.type)) throw new Error('Bilagor måste vara JPG, PNG, WebP, HEIC eller PDF.');
    if(file.size > 15 * 1024 * 1024) throw new Error(`${file.name} är större än 15 MB.`);
    const token = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const path = `incoming/${new Date().toISOString().slice(0,10)}/${token}-${safeMediaName(file.name)}`;
    const bucket = state.client.storage.from('family-contributions');
    const {error} = await bucket.upload(path,file,{cacheControl:'3600',upsert:false,contentType:file.type});
    if(error){
      if(contributionMigrationMissing(error)) throw new Error('Familjebidrag behöver aktiveras i Supabase med databasuppdatering 008.');
      throw error;
    }
    return {path,name:file.name,type:file.type,size:file.size};
  }
  async function submitFamilyContribution(payload,files=[]){
    if(!state.client) throw new Error('Familjearkivet är inte anslutet ännu.');
    const cleanFiles=[...files].slice(0,5);
    const uploaded=[];
    try{
      for(const file of cleanFiles) uploaded.push(await uploadContributionFile(file));
      const contributionId=crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const row={
        id:contributionId,
        contribution_type:payload.contributionType,
        entity_type:payload.entityType || null,
        entity_id:payload.entityId || null,
        contributor_name:String(payload.contributorName || '').trim(),
        contributor_email:String(payload.contributorEmail || '').trim(),
        title:String(payload.title || '').trim(),
        message:String(payload.message || '').trim(),
        source_details:String(payload.sourceDetails || '').trim() || null,
        attachment_paths:uploaded.map(item=>item.path),
        submitted_by:state.user?.id || null
      };
      const {error}=await state.client.from('family_contributions').insert(row);
      if(error){
        if(contributionMigrationMissing(error)) throw new Error('Familjebidrag behöver aktiveras i Supabase med databasuppdatering 008.');
        throw error;
      }
      return {id:contributionId,attachments:uploaded.length};
    }catch(error){
      if(uploaded.length) await state.client.storage.from('family-contributions').remove(uploaded.map(item=>item.path));
      throw error;
    }
  }

  async function loadFamilyContributions(){
    if(!state.client || !state.user) return {supported:true,rows:[]};
    let query=state.client.from('family_contributions').select('*').order('created_at',{ascending:false}).limit(250);
    if(!['editor','admin'].includes(state.profile?.role)) query=query.eq('submitted_by',state.user.id);
    const {data,error}=await query;
    if(error){
      if(contributionMigrationMissing(error)) return {supported:false,rows:[]};
      throw error;
    }
    return {supported:true,rows:data || []};
  }
  async function contributionAttachmentUrls(paths=[]){
    if(!state.client || !state.user || !paths.length) return [];
    const bucket=state.client.storage.from('family-contributions');
    const {data,error}=await bucket.createSignedUrls(paths,60 * 20);
    if(error) throw error;
    return (data || []).map((item,index)=>({path:paths[index],url:item.signedUrl,error:item.error || null}));
  }
  async function reviewFamilyContribution(id,statusValue,note=''){
    if(!state.client || !state.user) throw new Error('Du behöver logga in först.');
    if(!['editor','admin'].includes(state.profile?.role)) throw new Error('Du saknar behörighet att granska bidrag.');
    if(!['pending','reviewing','incorporated','rejected'].includes(statusValue)) throw new Error('Ogiltig granskningsstatus.');
    const completed=['incorporated','rejected'].includes(statusValue);
    const {error}=await state.client.from('family_contributions').update({
      status:statusValue,
      reviewed_by:state.user.id,
      reviewed_at:completed ? new Date().toISOString() : null,
      review_note:note || null
    }).eq('id',id);
    if(error) throw error;
  }

  async function loadAdminOverview(){
    if(!state.client || !state.user) throw new Error('Du behöver logga in först.');
    const role = state.profile?.role || 'contributor';
    const ownOnly = role !== 'admin';
    let changesQuery = state.client
      .from('change_requests')
      .select('id,entity_type,entity_id,operation,status,proposed_data,review_note,created_at,reviewed_at,submitted_by')
      .order('created_at',{ascending:false})
      .limit(100);
    if(ownOnly) changesQuery = changesQuery.eq('submitted_by',state.user.id);
    const canReview = role === 'admin';
    const [changesResult,revisionsResult,profilesResult,contributionsResult] = await Promise.all([
      changesQuery,
      canReview ? state.client.from('revisions').select('id,entity_type,entity_id,action,changed_by,created_at').order('created_at',{ascending:false}).limit(40) : Promise.resolve({data:[],error:null}),
      role === 'admin' ? state.client.from('profiles').select('id,display_name,email,role,created_at,updated_at').order('display_name') : Promise.resolve({data:[],error:null}),
      loadFamilyContributions()
    ]);
    const error = [changesResult,revisionsResult,profilesResult].find(result=>result.error)?.error;
    if(error) throw error;
    return {
      changes:changesResult.data || [],
      revisions:revisionsResult.data || [],
      profiles:profilesResult.data || [],
      contributions:contributionsResult.rows,
      contributionsSupported:contributionsResult.supported
    };
  }

  async function reviewChange(id,statusValue,note=''){
    if(!state.client || !state.user) throw new Error('Du behöver logga in först.');
    if(state.profile?.role !== 'admin') throw new Error('Endast administratörer kan granska ändringar.');
    if(!['approved','rejected'].includes(statusValue)) throw new Error('Ogiltig granskningsstatus.');
    const {data:request,error:loadError} = await state.client.from('change_requests').select('*').eq('id',id).single();
    if(loadError) throw loadError;
    if(request.status !== 'pending') throw new Error('Ändringsförslaget har redan behandlats.');
    if(statusValue === 'approved'){
      if(request.operation === 'delete'){
        await deleteArchiveEntity(request.entity_type,request.entity_id,request.proposed_data || {});
      }else{
        await submitChange(request.entity_type,request.entity_id,request.proposed_data,request.operation);
        if(['person','place'].includes(request.entity_type)){
          let mediaQuery=state.client.from('media').update({
            publish_status:'published',visibility:request.proposed_data?.visibility || 'public'
          }).eq('uploaded_by',request.submitted_by).eq('publish_status','draft');
          mediaQuery=request.entity_type === 'person' ? mediaQuery.eq('person_id',request.entity_id) : mediaQuery.eq('place_id',request.entity_id);
          const {error:mediaError}=await mediaQuery;if(mediaError) throw mediaError;
        }
      }
    }
    const {error} = await state.client.from('change_requests').update({
      status:statusValue,reviewed_by:state.user.id,reviewed_at:new Date().toISOString(),review_note:note || null
    }).eq('id',id).eq('status','pending');
    if(error) throw error;
  }

  async function updateMemberRole(id,role){
    if(!state.client || state.profile?.role !== 'admin') throw new Error('Endast administratörer kan ändra roller.');
    if(!['contributor','editor','admin'].includes(role)) throw new Error('Ogiltig roll.');
    const {error} = await state.client.from('profiles').update({role}).eq('id',id);
    if(error) throw error;
  }

  async function inviteEditor(email,displayName){
    if(!state.client || !state.user || state.profile?.role !== 'admin') throw new Error('Endast administratörer kan bjuda in redaktörer.');
    const {data,error}=await state.client.functions.invoke('invite-editor',{body:{email,displayName}});
    if(error){
      let message=error.message || 'Inbjudan kunde inte skickas.';
      try{const body=await error.context?.json?.();if(body?.error)message=body.error;}catch{}
      throw new Error(message);
    }
    return data;
  }

  function uniqueIds(values){ return [...new Set((values || []).filter(Boolean))]; }

  async function loadFamilyUnit(id){
    if(!id) return null;
    const {data,error} = await state.client.from('family_units').select('id,generation,branch,person_ids,child_unit_ids,content').eq('id',id).maybeSingle();
    if(error) throw error;
    return data;
  }

  async function updatePersonRelations(id, updater){
    if(!id) return;
    const {data,error:loadError} = await state.client.from('people').select('content').eq('id',id).maybeSingle();
    if(loadError) throw loadError;
    if(!data) return;
    const content = updater({...data.content});
    const {error} = await state.client.from('people').update({content,updated_by:state.user.id}).eq('id',id);
    if(error) throw error;
  }

  async function applyTreePlacement(personId, placement, previous={}){
    if(!placement?.unitId) return;
    for(const parentUnit of placement.parentUnitsToCreate || []){
      const existingParentUnit = await loadFamilyUnit(parentUnit.id);
      const {error} = await state.client.from('family_units').upsert({
        id:parentUnit.id,
        generation:existingParentUnit?.generation ?? parentUnit.generation ?? ((placement.generation ?? 8)-1),
        branch:(existingParentUnit?.branch && existingParentUnit.branch !== 'shared') ? existingParentUnit.branch : (parentUnit.branch || placement.branch || 'shared'),
        person_ids:uniqueIds([...(existingParentUnit?.person_ids || []),...(parentUnit.personIds || [])]),
        child_unit_ids:uniqueIds([...(existingParentUnit?.child_unit_ids || []),...(parentUnit.childUnitIds || []),placement.unitId]),
        content:{
          ...(existingParentUnit?.content || {}),
          ...(parentUnit.lane?{lane:parentUnit.lane}:{}),
          direct:!!(existingParentUnit?.content?.direct || parentUnit.direct),
          heir:!!(existingParentUnit?.content?.heir || parentUnit.direct)
        }
      });
      if(error) throw error;
    }
    for(const childUnit of placement.childUnitsToCreate || []){
      const existingChildUnit = await loadFamilyUnit(childUnit.id);
      if(existingChildUnit) continue;
      const {error} = await state.client.from('family_units').upsert({
        id:childUnit.id,generation:childUnit.generation ?? ((placement.generation ?? 7)+1),
        branch:childUnit.branch || placement.branch || 'shared',person_ids:[childUnit.personId],child_unit_ids:[],
        content:{...(childUnit.lane?{lane:childUnit.lane}:{}),direct:!!childUnit.direct,heir:!!childUnit.direct}
      });
      if(error) throw error;
    }
    const existing = await loadFamilyUnit(placement.unitId);
    const content = {
      ...(existing?.content || {}),
      ...(placement.lane ? {lane:placement.lane} : {}),
      direct:!!placement.direct,
      heir:!!placement.direct
    };
    const unitRow = {
      id:placement.unitId,
      generation:existing?.generation ?? placement.generation ?? 8,
      branch:(existing?.branch && existing.branch !== 'shared') ? existing.branch : (placement.branch || existing?.branch || 'shared'),
      person_ids:uniqueIds([...(existing?.person_ids || []),personId]),
      child_unit_ids:uniqueIds([...(existing?.child_unit_ids || []),...(placement.childUnitIds || [])]),
      content
    };
    const {error:unitError} = await state.client.from('family_units').upsert(unitRow);
    if(unitError) throw unitError;

    for(const parentUnitId of uniqueIds(placement.parentUnitIds)){
      const parentUnit = await loadFamilyUnit(parentUnitId);
      if(!parentUnit) continue;
      const {error} = await state.client.from('family_units').update({
        child_unit_ids:uniqueIds([...(parentUnit.child_unit_ids || []),placement.unitId]),
        content:{
          ...(parentUnit.content || {}),
          ...(placement.lane&&!parentUnit.content?.lane?{lane:placement.lane}:{}),
          direct:!!(parentUnit.content?.direct || placement.direct),
          heir:!!(parentUnit.content?.heir || placement.direct)
        }
      }).eq('id',parentUnitId);
      if(error) throw error;
    }

    for(const parentId of uniqueIds(placement.parentIds)){
      await updatePersonRelations(parentId,current=>({...current,children:uniqueIds([...(current.children || []),personId])}));
    }
    for(const childId of uniqueIds(placement.childIds)){
      await updatePersonRelations(childId,current=>({...current,parents:uniqueIds([...(current.parents || []),personId])}));
    }
    if(placement.partnerId){
      await updatePersonRelations(placement.partnerId,current=>({...current,partner:personId}));
    }
    for(const siblingId of uniqueIds(placement.siblingIds || [placement.siblingId])){
      await updatePersonRelations(siblingId,current=>({...current,siblings:uniqueIds([...(current.siblings || []),personId])}));
    }
    for(const parentId of uniqueIds(previous.parents).filter(id=>!(placement.parentIds || []).includes(id))){
      await updatePersonRelations(parentId,current=>({...current,children:(current.children || []).filter(id=>id!==personId)}));
    }
    for(const parentUnitId of uniqueIds(placement.parentUnitIdsToDisconnect)){
      const parentUnit = await loadFamilyUnit(parentUnitId);
      if(!parentUnit || !(parentUnit.child_unit_ids || []).includes(placement.unitId)) continue;
      const {data:members,error:membersError} = await state.client.from('people').select('id,content').in('id',unitRow.person_ids);
      if(membersError) throw membersError;
      // A couple's card may still connect through the other spouse's parents.
      const stillRelated = (members || []).some(member=>(member.content?.parents || []).some(id=>(parentUnit.person_ids || []).includes(id)));
      if(stillRelated) continue;
      const {error} = await state.client.from('family_units').update({
        child_unit_ids:parentUnit.child_unit_ids.filter(id=>id!==placement.unitId)
      }).eq('id',parentUnitId);
      if(error) throw error;
    }
  }

  async function deleteArchiveEntity(entityType,entityId,payload={}){
    if(!state.client || !state.user) throw new Error('Du behöver logga in först.');
    if(!['person','place'].includes(entityType)) throw new Error('Den här typen av radering stöds inte.');
    const role = state.profile?.role || 'contributor';
    if(role !== 'admin'){
      const {error} = await state.client.from('change_requests').insert({
        entity_type:entityType,entity_id:entityId,operation:'delete',proposed_data:payload,
        submitted_by:state.user.id
      });
      if(error) throw error;
      return {mode:'pending'};
    }
    const {error} = await state.client.rpc('delete_archive_entity',{
      p_entity_type:entityType,p_entity_id:entityId,p_record_name:payload.name || null
    });
    if(error){
      if(['PGRST202','42883'].includes(error.code) || /delete_archive_entity|archive_tombstones/i.test(error.message || '')){
        throw new Error('Radering behöver först aktiveras i Supabase med databasuppdatering 007.');
      }
      throw error;
    }
    return {mode:'published'};
  }

  async function submitChange(entityType, entityId, payload, operation='update'){
    if(!state.client || !state.user) return {mode:'local'};
    if(operation === 'delete') return deleteArchiveEntity(entityType,entityId,payload || {});
    const role = state.profile?.role || 'contributor';
    if(role === 'admin'){
      if(entityType === 'person'){
        const {treePlacement,...personPayload} = payload;
        let previous = treePlacement?.previousRelations || {};
        if(treePlacement){
          const {data,error} = await state.client.from('people').select('content').eq('id',entityId).maybeSingle();
          if(error) throw error;
          if(data) previous = data.content || {};
        }
        const aliases = uniqueNames(personPayload.aliases || personPayload.alt || [],personPayload.name);
        const content = {...personPayload,aliases,alt:aliases.join(' / ')};
        const row = {
          id:entityId, slug:personPayload.slug || entityId.replaceAll('_','-'), name:personPayload.name,
          alt_name:aliases.join(' / ') || null, branch:personPayload.branch || 'shared', is_direct:!!personPayload.direct,
          is_living:!!personPayload.isLiving, visibility:personPayload.visibility || 'public', content,
          updated_by:state.user.id
        };
        const {error} = await state.client.from('people').upsert(row); if(error) throw error;
        if(treePlacement) await applyTreePlacement(entityId,treePlacement,previous);
      }else if(entityType === 'place'){
        const content = {...payload,aliases:uniqueNames(payload.aliases || [],payload.name)};
        const row = {
          id:entityId, slug:payload.slug || entityId.replaceAll('_','-'), name:payload.name,
          area:payload.area || null, latitude:payload.lat ?? null, longitude:payload.lng ?? null,
          visibility:payload.visibility || 'public', content, updated_by:state.user.id
        };
        const {error} = await state.client.from('places').upsert(row); if(error) throw error;
      }
      return {mode:'published'};
    }
    const {error} = await state.client.from('change_requests').insert({
      entity_type:entityType, entity_id:entityId, operation, proposed_data:payload,
      submitted_by:state.user.id
    });
    if(error) throw error;
    return {mode:'pending'};
  }

  window.FamilyData = {init,status,loadSnapshot,refreshSnapshot,loadAdminOverview,signInWithPassword,sendPasswordReset,updatePassword,sendMagicLink,signOut,uploadPublicImage,submitFamilyContribution,contributionAttachmentUrls,reviewFamilyContribution,submitChange,deleteArchiveEntity,reviewChange,updateMemberRole,inviteEditor};
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded',init,{once:true});
  else init();
})();

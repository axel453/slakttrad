const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const admin = fs.readFileSync(path.join(root, 'admin/admin.js'), 'utf8');
const shared = fs.readFileSync(path.join(root, 'shared-data.js'), 'utf8');
const activityMigration = fs.readFileSync(path.join(root, 'supabase/migrations/010_public_activity_feed.sql'), 'utf8');
const copy = value => JSON.parse(JSON.stringify(value));

// Exercise the existing browser functions with isolated data and no live writes.
function sourceFunction(source, name, indent = '') {
  const match = new RegExp('^' + indent + '(?:async )?function ' + name + '\\(', 'm').exec(source);
  assert.ok(match, name);
  const tail = source.slice(match.index + match[0].length);
  const next = new RegExp('^' + indent + '(?:async )?function ', 'm').exec(tail);
  assert.ok(next, 'function following ' + name);
  return source.slice(match.index, match.index + match[0].length + next.index);
}
function loadFunctions(ctx, source, names, indent = '') {
  names.forEach(name => vm.runInContext(sourceFunction(source, name, indent), ctx));
}
function snapshot(people = {}, units = [], places = []) {
  return {people, units, places, deleted:{people:[], places:[]}};
}
const chicagoRecords = app.split('// BEGIN CHICAGO RESIDENCE RECORDS')[1].split('// END CHICAGO RESIDENCE RECORDS')[0];
function appContext(base = snapshot()) {
  const ctx = vm.createContext({
    PEOPLE:copy(base.people), PLACES:copy(base.places), UNITS:copy(base.units),
    archiveBase:copy(base), knownSharedIds:{people:new Set(),places:new Set()},
    UNIT_BY_ID:{}, PERSON_TO_UNIT:{}, PARTNER:{}, EDGES:[],
    MOTHER_UNITS:new Set(), MOTHER_MOTHER_UNITS:new Set(), MOTHER_FATHER_UNITS:new Set(),
    FATHER_UNITS:new Set(), FATHER_MOTHER_UNITS:new Set(), FATHER_FATHER_UNITS:new Set(),
    DIRECT_UNITS:new Set(), DIRECT_HEIRS:new Set(), DIRECT_EDGES:new Set(),
    archiveBaseSets:Array.from({length:8},()=>[]),
    manualData:{people:{},units:[],places:[],edits:{},placeEdits:{},drafts:{people:{},places:{}}},
    placeMarkers:{}, placeMap:null, currentPlaceId:null, currentPanelPersonId:null,
    window:{}, document:{getElementById:()=>null}, initializedFeatures:{},
    normalizePersonNames:()=>{}, normalizePlaceNames:()=>{}, invalidateEntityReferenceCache:()=>{},
    unitBranch:unit=>unit.branch || 'shared', motherLane:unit=>unit.lane, fatherLane:unit=>unit.lane,
    activePageMode:()=> 'test', syncPlaceMarker:()=>{}, ensurePlaceMarker:()=>{},
    refreshArchiveFilterOptions:()=>{}, refreshEditorSelects:()=>{}, renderArchives:()=>{},
    renderPlaceList:()=>{}, refreshSelectedPlace:()=>{}, closePanel:()=>{}, closeLightbox:()=>{},
    slugifyUrl:value=>value
  });
  loadFunctions(ctx, app, ['uniqueIds','cloneRecord','registerUnitBranch','rebuildUnitIndexes',
    'applyManualPerson','applyManualUnit','applyManualPlace','applyManualPlaceEdit',
    'addPersonRelationLinks','removePersonRelationLinks','applySharedDeletions',
    'resetSharedView','ensureRelationUnits','clearUnavailableViews','applySharedSnapshot']);
  vm.runInContext(chicagoRecords,ctx);
  ctx.rebuildUnitIndexes();
  return ctx;
}
function adminContext(people = {}, units = []) {
  const ctx = vm.createContext({state:{people,units}, DIRECT_HEIRS:new Set()});
  loadFunctions(ctx, admin, ['uniqueIds','unitForPerson','parentUnitsFor','unitBranch','unitLane','personBranch','personTreePlacement'], '  ');
  return ctx;
}
function memoryClient(tables, gate) {
  const db = copy({people:[],places:[],family_units:[],archive_tombstones:[],profiles:[],...tables});
  const client = {from(table) {
    let operation = 'select', payload, single = false;
    const filters = [];
    const query = {
      select(){return query;}, eq(key,value){filters.push(row=>row[key]===value);return query;},
      in(key,values){filters.push(row=>values.includes(row[key]));return query;},
      maybeSingle(){single=true;return query;}, single(){single=true;return query;},
      insert(row){operation='insert';payload=copy(row);return query;},
      upsert(row){operation='upsert';payload=copy(row);return query;},
      update(row){operation='update';payload=copy(row);return query;},
      then(resolve,reject){return (async()=>{
        if(gate) await gate;
        const rows=db[table];
        if(operation==='insert') rows.push(payload);
        else if(operation==='upsert') {
          const current=rows.find(row=>row.id===payload.id);
          if(current)Object.assign(current,payload);else rows.push(payload);
        }else if(operation==='update') rows.filter(row=>filters.every(filter=>filter(row))).forEach(row=>Object.assign(row,payload));
        const result=rows.filter(row=>filters.every(filter=>filter(row)));
        return {data:copy(single?(result[0]||null):result),error:null};
      })().then(resolve,reject);}
    };
    return query;
  }};
  return {db,client};
}
function sharedContext(tables = {}, gate) {
  const events=[],timers=[];
  const ctx=vm.createContext({
    window:{},document:{readyState:'loading',addEventListener(){},dispatchEvent:event=>events.push(event)},
    CustomEvent:class {constructor(type,options){this.type=type;this.detail=options.detail;}},
    setTimeout:callback=>{timers.push(callback);},Date
  });
  vm.runInContext(shared.replace('  window.FamilyData =', '  window.testAccess = {state,handleAuthChange};\n  window.FamilyData ='),ctx);
  const storage=memoryClient(tables,gate);
  Object.assign(ctx.window.testAccess.state,{client:storage.client,user:{id:'editor',email:'test@example.test'},profile:{role:'editor'}});
  return {...storage,api:ctx.window.FamilyData,...ctx.window.testAccess,events,timers};
}

test('public activity feed only exposes published public archive records',()=>{
  assert.match(activityMigration,/security definer/i);
  assert.match(activityMigration,/person\.publish_status = 'published'/);
  assert.match(activityMigration,/person\.visibility = 'public'/);
  assert.match(activityMigration,/not coalesce\(person\.is_living, false\)/);
  assert.match(activityMigration,/place\.publish_status = 'published'/);
  assert.match(activityMigration,/place\.visibility = 'public'/);
  assert.match(activityMigration,/revoke all on function public\.get_public_archive_activity/);
  assert.doesNotMatch(activityMigration,/changed_by|updated_by|email/);
});

test('home activity UI is backed by the public activity RPC',()=>{
  assert.match(shared,/rpc\('get_public_archive_activity'/);
  assert.match(app,/function renderHomeActivity\(/);
  assert.match(fs.readFileSync(path.join(root,'index.html'),'utf8'),/id="homeActivity"/);
});

test('restricted records disappear, local copies cannot restore them, and login restores them',()=>{
  const ctx=appContext();
  ctx.manualData.people.secret={name:'Old local private copy'};
  ctx.applySharedSnapshot(snapshot({secret:{name:'Family person',visibility:'family'}}));
  ctx.applySharedSnapshot(snapshot());
  assert.equal(ctx.PEOPLE.secret,undefined);
  ctx.applySharedSnapshot(snapshot());
  assert.equal(ctx.PEOPLE.secret,undefined);
  ctx.applySharedSnapshot(snapshot({secret:{name:'Family person',visibility:'family'}}));
  assert.equal(ctx.PEOPLE.secret.name,'Family person');
});

test('omitted shared records cannot reappear from bundled data',()=>{
  const ctx=appContext(snapshot({secret:{name:'Bundled name'}}));
  ctx.applySharedSnapshot(snapshot({secret:{name:'Private name',visibility:'private'}}));
  ctx.applySharedSnapshot(snapshot());
  assert.equal(ctx.PEOPLE.secret,undefined);
});

test('cleared coordinates override bundled and previously loaded positions',async()=>{
  const storage=sharedContext({places:[{id:'farm',name:'Farm',latitude:null,longitude:null,content:{}}]});
  const current=await storage.api.loadSnapshot();
  assert.equal(current.places[0].lat,null);
  const ctx=appContext(snapshot({},[],[{id:'farm',name:'Farm',lat:57,lng:12}]));
  ctx.applySharedSnapshot(current);
  assert.equal(ctx.PLACES[0].lat,null);
  assert.equal(ctx.PLACES[0].lng,null);
});

test('coordinate removal removes the actual map marker',()=>{
  const removed=[];
  const ctx=appContext();
  ctx.window.L={}; ctx.placeMap={removeLayer:marker=>removed.push(marker)};
  ctx.placeMarkers.farm={id:'marker'};
  loadFunctions(ctx,app,['hasCoords','syncPlaceMarker']);
  ctx.syncPlaceMarker({id:'farm',lat:null,lng:null});
  assert.equal(removed.length,1);
  assert.equal(ctx.placeMarkers.farm,undefined);
});

test('a sibling does not inherit the direct-ancestor marker',()=>{
  const unit={id:'ancestor_unit',persons:['ancestor'],gen:4,heir:true};
  const ctx=adminContext({ancestor:{direct:true}},[unit]);
  const result=ctx.personTreePlacement('sibling',{parentIds:[],childIds:[],siblingIds:['ancestor'],siblingUnit:unit,branch:'mother'},false);
  assert.equal(result.direct,false);
});

test('a couple keeps its direct marker when the other spouse is direct',()=>{
  const unit={id:'couple',persons:['person','spouse'],gen:4};
  const ctx=adminContext({person:{},spouse:{direct:true}},[unit]);
  const result=ctx.personTreePlacement('person',{parentIds:[],childIds:[],siblingIds:[],branch:'mother'},false);
  assert.equal(result.direct,true);
});

test('gallery image metadata keeps captions and categories intact',()=>{
  const ctx=vm.createContext({});
  vm.runInContext("const imageCategories={person:'Personporträtt',document:'Dokument',object:'Föremål',place:'Gård eller plats'};",ctx);
  ctx.rows=value=>String(value||'').split(/\n+/).map(row=>row.trim()).filter(Boolean);
  loadFunctions(ctx,admin,['uniqueIds','imageCategory','inferImageCategory','imagePersonIds','imageText','images'],'  ');
  const original=[{src:'https://example.test/kyrkbok.jpg',caption:'Kyrkbok | sida 14',category:'document'}];
  const serialized=ctx.imageText(original);
  assert.equal(serialized,'https://example.test/kyrkbok.jpg | Kyrkbok | sida 14 | document');
  assert.deepEqual(copy(ctx.images(serialized)),original);
});

test('gallery image metadata round-trips tagged people',()=>{
  const ctx=vm.createContext({});
  vm.runInContext("const imageCategories={person:'Personporträtt',document:'Dokument',object:'Föremål',place:'Gård eller plats'};",ctx);
  ctx.rows=value=>String(value||'').split(/\n+/).map(row=>row.trim()).filter(Boolean);
  loadFunctions(ctx,admin,['uniqueIds','imageCategory','inferImageCategory','imagePersonIds','imageText','images'],'  ');
  const original=[{src:'/family.jpg',caption:'Familjen på gården',category:'person',personIds:['anna','karl']}];
  const serialized=ctx.imageText(original);
  assert.equal(serialized,'/family.jpg | Familjen på gården | person | tags:anna,karl');
  assert.deepEqual(copy(ctx.images(serialized)),original);
});

test('gallery archive rows point back to their person and place',()=>{
  const ctx=vm.createContext({
    PEOPLE:{person_1:{name:'Anna Andersson',photo:'/anna.jpg',images:[{src:'/brev.jpg',caption:'Ett brev',category:'document'}]}},
    PLACES:[{id:'farm_1',name:'Valagården',images:[{src:'/garden.jpg',caption:'Gården'}]}],
    PERSON_PLACEHOLDER:'/assets/person-placeholder.svg',
    routePersonUrl:id=>`/personer/${id}/`,routePlaceUrl:id=>`/gardar/${id}/`
  });
  ctx.visiblePlaces=()=>ctx.PLACES;
  vm.runInContext("const IMAGE_CATEGORY_LABELS={person:'Personporträtt',document:'Dokument',object:'Föremål',place:'Gård eller plats'};",ctx);
  loadFunctions(ctx,app,['normalizeImageCategory','inferImageCategory','imagePersonIds','parseImageValue','normalizedImages','galleryArchiveRows']);
  const rows=copy(ctx.galleryArchiveRows());
  assert.equal(rows.length,3);
  assert.ok(rows.some(row=>row.ownerName==='Anna Andersson'&&row.category==='person'&&row.ownerUrl==='/personer/person_1/'));
  assert.ok(rows.some(row=>row.caption==='Ett brev'&&row.category==='document'));
  assert.ok(rows.some(row=>row.ownerName==='Valagården'&&row.category==='place'&&row.ownerUrl==='/gardar/farm_1/'));
});

test('legacy document captions are classified without rewriting their source data',()=>{
  const ctx=vm.createContext({});
  vm.runInContext("const IMAGE_CATEGORY_LABELS={person:'Personporträtt',document:'Dokument',object:'Föremål',place:'Gård eller plats'};",ctx);
  loadFunctions(ctx,app,['normalizeImageCategory','inferImageCategory','imagePersonIds','parseImageValue']);
  assert.equal(ctx.parseImageValue({src:'/school.jpg',caption:'Anna Brittas skolbetyg'},'person').category,'document');
  assert.equal(ctx.parseImageValue({src:'/portrait.jpg',caption:'Porträtt av Anna'},'person').category,'person');
});

test('a tagged image appears on every tagged central person page',()=>{
  const ctx=vm.createContext({
    PEOPLE:{
      anna:{name:'Anna',images:[]},
      karl:{name:'Karl',images:[{src:'/family.jpg',caption:'Anna och Karl',category:'person',personIds:['anna']}]}
    },
    PLACES:[{id:'farm',name:'Gården',images:[{src:'/yard.jpg',caption:'Anna på gården',category:'place',personIds:['anna']}]}],
    PERSON_PLACEHOLDER:'/assets/person-placeholder.svg'
  });
  ctx.visiblePlaces=()=>ctx.PLACES;
  vm.runInContext("const IMAGE_CATEGORY_LABELS={person:'Personporträtt',document:'Dokument',object:'Föremål',place:'Gård eller plats'};",ctx);
  loadFunctions(ctx,app,['normalizeImageCategory','inferImageCategory','imagePersonIds','parseImageValue','normalizedImages','personGalleryImages']);
  assert.deepEqual(copy(ctx.personGalleryImages('anna')).map(image=>image.src),['/family.jpg','/yard.jpg']);
});

test('relationship finder returns the shortest documented family chain',()=>{
  const ctx=vm.createContext({PEOPLE:{},PARTNER:{}});
  loadFunctions(ctx,app,['buildRelationshipGraph','findRelationshipPath','relationshipDescription']);
  const people={
    axel:{name:'Axel',parents:['gerd','goran']},
    gerd:{name:'Gerd',children:['axel'],parents:['karin']},
    goran:{name:'Göran',children:['axel']},
    karin:{name:'Karin',children:['gerd']},
    sibling:{name:'Ebba',parents:['gerd','goran']}
  };
  const path=copy(ctx.findRelationshipPath('axel','karin',people,{}));
  assert.deepEqual(path,[{id:'axel',relation:null},{id:'gerd',relation:'parent'},{id:'karin',relation:'parent'}]);
  assert.equal(ctx.relationshipDescription(path,people),'Karin är mor- eller farförälder till Axel.');
  const siblingPath=copy(ctx.findRelationshipPath('axel','sibling',people,{}));
  assert.deepEqual(siblingPath.map(step=>step.relation),[null,'parent','child']);
  assert.equal(ctx.relationshipDescription(siblingPath,people),'Axel och Ebba är syskon.');
});

test('relationship finder includes spouses but does not invent missing links',()=>{
  const ctx=vm.createContext({PEOPLE:{},PARTNER:{}});
  loadFunctions(ctx,app,['buildRelationshipGraph','findRelationshipPath','relationshipDescription']);
  const people={anna:{name:'Anna'},anders:{name:'Anders'},unlinked:{name:'Okänd'}};
  const partners={anna:'anders'};
  const spousePath=copy(ctx.findRelationshipPath('anna','anders',people,partners));
  assert.deepEqual(spousePath,[{id:'anna',relation:null},{id:'anders',relation:'partner'}]);
  assert.equal(ctx.relationshipDescription(spousePath,people),'Anna och Anders är registrerade som makar eller partner.');
  assert.deepEqual(copy(ctx.findRelationshipPath('anna','unlinked',people,partners)),[]);
});

test('historical journey matches complete place names without confusing Ås with föds',()=>{
  const ctx=vm.createContext({PEOPLE:{},PLACES:[],STATUS_LABEL:{confirmed:'Bekräftat'}});
  loadFunctions(ctx,app,['nameKey','uniqueNames','placeAliases','buildTimeline','normalizeSearchText','hasCoords','journeyPlaceMentionIndex','journeyPlacesForText','journeyEventConfidence','buildPersonJourney','journeyRouteStops']);
  const places=[
    {id:'as',name:'Ås',lat:57.2,lng:12.2},
    {id:'aryd',name:'Åryd',lat:56.2,lng:15},
    {id:'brakne',name:'Bräkne-Hoby',aliases:['Efvaryd'],lat:56.22,lng:15.12},
    {id:'landskrona',name:'Landskrona stadsförsamling',aliases:['Landskrona'],lat:55.87,lng:12.83}
  ];
  assert.deepEqual(copy(ctx.journeyPlacesForText('Föds i Åryd.',places)).map(place=>place.id),['aryd']);
  const people={alma:{name:'Alma',status:'confirmed',timeline:[
    ['1900','Föds i Åryd.'],
    ['1916','Flyttar från Bräkne-Hoby/Efvaryd till Landskrona/Sten Sture.']
  ]}};
  const journey=copy(ctx.buildPersonJourney('alma',people,places));
  assert.deepEqual(journey[1].places.map(place=>place.id),['brakne','landskrona']);
  assert.deepEqual(copy(ctx.journeyRouteStops(journey)).map(stop=>stop.place.id),['aryd','brakne','landskrona']);
});

test('historical journey keeps unmapped and uncertain events visible',()=>{
  const ctx=vm.createContext({PEOPLE:{},PLACES:[],STATUS_LABEL:{confirmed:'Bekräftat'}});
  loadFunctions(ctx,app,['nameKey','uniqueNames','placeAliases','buildTimeline','normalizeSearchText','hasCoords','journeyPlaceMentionIndex','journeyPlacesForText','journeyEventConfidence','buildPersonJourney']);
  const journey=copy(ctx.buildPersonJourney('person',{person:{name:'Person',status:'confirmed',timeline:[['1923','Datumet är svårläst, möjligen i april.']]}},[]));
  assert.equal(journey.length,1);
  assert.deepEqual(journey[0].places,[]);
  assert.equal(journey[0].confidence,'Osäker eller preliminär uppgift');
});

test('story mode builds chapters only from documented archive data',()=>{
  const ctx=vm.createContext({PEOPLE:{},PLACES:[],PARTNER:{}});
  loadFunctions(ctx,app,['nameKey','uniqueNames','placeAliases','buildTimeline','textItems','normalizeSearchText','journeyPlaceMentionIndex','journeyPlacesForText','buildPersonStory']);
  const people={
    anna:{name:'Anna Andersdotter',born:'1840',died:'1912',place:'Träslöv',story:['Anna växte upp i Träslöv.','Hon arbetade på gården.'],timeline:[['1865','Flyttar till Tvååker.']],parents:['mother'],children:['child']},
    mother:{name:'Modern'},child:{name:'Barnet'},partner:{name:'Maken'}
  };
  const places=[{id:'traslov',name:'Träslöv'},{id:'tvaaker',name:'Tvååker'}];
  const chapters=copy(ctx.buildPersonStory('anna',people,places,{anna:'partner'}));
  assert.equal(chapters[0].title,'Anna Andersdotter');
  assert.ok(chapters.some(chapter=>chapter.kind==='Livshistoria'&&chapter.body.includes('Hon arbetade på gården.')));
  assert.ok(chapters.some(chapter=>chapter.kind==='Livslinje'&&chapter.date==='1865'&&chapter.placeIds.includes('tvaaker')));
  assert.deepEqual(chapters.at(-1).relations.map(row=>row.id),['mother','partner','child']);
});

test('all new ancestor generations appear regardless of input order',()=>{
  for(const order of [['grandparent','parent','child'],['child','parent','grandparent']]){
    const people={grandparent:{},parent:{parents:['grandparent']},child:{parents:['parent']}};
    const ctx=appContext();
    ctx.applySharedSnapshot(snapshot(Object.fromEntries(order.map(id=>[id,people[id]])),[
      {id:'child_unit',persons:['child'],children:[],gen:0,heir:true,branch:'mother'}
    ]));
    assert.ok(ctx.PERSON_TO_UNIT.parent);
    assert.ok(ctx.PERSON_TO_UNIT.grandparent);
    assert.equal(ctx.UNIT_BY_ID[ctx.PERSON_TO_UNIT.grandparent].gen,-2);
    assert.equal(ctx.UNIT_BY_ID[ctx.PERSON_TO_UNIT.grandparent].heir,true);
  }
});

test('repeated snapshots do not duplicate derived ancestors or change their source',()=>{
  const current=snapshot({parent:{parents:['grandparent']},grandparent:{},child:{parents:['parent']}},[
    {id:'child_unit',persons:['child'],children:[],gen:4,heir:true}
  ]);
  const before=copy(current),ctx=appContext();
  ctx.applySharedSnapshot(current);
  ctx.applySharedSnapshot(current);
  assert.equal(ctx.UNITS.length,3);
  assert.deepEqual(current,before);
});

test('the next snapshot removes previously derived ancestors and edges',()=>{
  const ctx=appContext();
  const unit={id:'child_unit',persons:['child'],children:[],gen:4,heir:true};
  ctx.applySharedSnapshot(snapshot({child:{parents:['parent']},parent:{}},[unit]));
  ctx.applySharedSnapshot(snapshot({child:{parents:[]},parent:{children:[]}},[unit]));
  assert.equal(ctx.UNITS.length,1);
  assert.equal(ctx.EDGES.length,0);
});

test('parent removal is submitted as a tree update',async()=>{
  const current={name:'Child',slug:'child',parents:['parent'],direct:false};
  const ctx=adminContext({child:current,parent:{}},[
    {id:'child_unit',persons:['child'],children:[],gen:4},
    {id:'parent_unit',persons:['parent'],children:['child_unit'],gen:3}
  ]);
  const fields={fName:'Child',fBranch:'mother',fVisibility:'public',fDirect:'no'};
  let payload;
  Object.assign(ctx,{
    document:{getElementById:id=>({value:fields[id]||''})},
    editedAliases:()=>[],formerNames:()=>[],profileCropValue:()=>({}),clearEditorDraft:()=>{},toast:()=>{},
    refreshData:async()=>{},navigate:()=>{},
    window:{FamilyData:{submitChange:async(type,id,value)=>{payload=value;return {mode:'published'};}}}
  });
  loadFunctions(ctx,admin,['clone','rows','pairs','images','personRelations','val','savePerson','publishedMessage'],'  ');
  await ctx.savePerson({preventDefault(){},submitter:{},currentTarget:{}},'child',current);
  assert.deepEqual(copy(payload.parents),[]);
  assert.deepEqual(copy(payload.treePlacement.parentUnitIdsToDisconnect),['parent_unit']);
});

test('parent removal cleans the inverse record and line without erasing other children',async()=>{
  const storage=sharedContext({
    people:[{id:'child',content:{parents:['parent']}},{id:'parent',content:{children:['child','other']}}],
    family_units:[
      {id:'child_unit',person_ids:['child'],child_unit_ids:[],generation:4,content:{}},
      {id:'parent_unit',person_ids:['parent'],child_unit_ids:['child_unit','other_unit'],content:{}}
    ]
  });
  storage.state.profile.role='admin';
  await storage.api.submitChange('person','child',{name:'Child',parents:[],treePlacement:{
    unitId:'child_unit',parentIds:[],parentUnitIds:[],parentUnitIdsToDisconnect:['parent_unit']
  }});
  assert.deepEqual(storage.db.people.find(row=>row.id==='parent').content.children,['other']);
  assert.deepEqual(storage.db.family_units.find(row=>row.id==='parent_unit').child_unit_ids,['other_unit']);
});

test('shared parent line remains when it still belongs to the other spouse',async()=>{
  const storage=sharedContext({
    people:[{id:'child',content:{parents:['parent']}},{id:'spouse',content:{parents:['parent']}},{id:'parent',content:{children:['child','spouse']}}],
    family_units:[
      {id:'couple',person_ids:['child','spouse'],child_unit_ids:[],content:{}},
      {id:'parent_unit',person_ids:['parent'],child_unit_ids:['couple'],content:{}}
    ]
  });
  storage.state.profile.role='admin';
  await storage.api.submitChange('person','child',{name:'Child',parents:[],treePlacement:{
    unitId:'couple',parentIds:[],parentUnitIds:[],parentUnitIdsToDisconnect:['parent_unit']
  }});
  assert.deepEqual(storage.db.family_units.find(row=>row.id==='parent_unit').child_unit_ids,['couple']);
});

test('editor changes are queued without changing the published archive',async()=>{
  const storage=sharedContext({
    people:[{id:'anna',name:'Anna',content:{name:'Anna'}}],change_requests:[]
  });
  storage.state.profile.role='editor';
  const result=await storage.api.submitChange('person','anna',{name:'Anna Andersson',visibility:'public'},'update');
  assert.equal(result.mode,'pending');
  assert.equal(storage.db.people[0].name,'Anna');
  assert.equal(storage.db.change_requests.length,1);
  assert.equal(storage.db.change_requests[0].submitted_by,'editor');
  assert.equal(storage.db.change_requests[0].status,undefined);
});

test('administrator changes can still publish directly',async()=>{
  const storage=sharedContext({people:[{id:'anna',name:'Anna',content:{name:'Anna'}}],change_requests:[]});
  storage.state.profile.role='admin';
  const result=await storage.api.submitChange('person','anna',{name:'Anna Andersson',visibility:'public'},'update');
  assert.equal(result.mode,'published');
  assert.equal(storage.db.people[0].name,'Anna Andersson');
  assert.equal(storage.db.change_requests.length,0);
});

test('auth callback is synchronous and schedules database work outside the auth lock',async()=>{
  const storage=sharedContext();
  let queried=false;
  storage.state.client={from(){queried=true;throw Error('Only deferred work may query');}};
  const result=storage.handleAuthChange('SIGNED_OUT',null);
  assert.equal(result,undefined);
  assert.equal(queried,false);
  assert.equal(storage.timers.length,1);
});

test('logout publishes a public-only view even when the next network request fails',async()=>{
  const storage=sharedContext();
  storage.state.lastSnapshot=snapshot({secret:{visibility:'family'},public:{visibility:'public'}},[],[{id:'secret_place',visibility:'private'}]);
  storage.state.client={from(){throw Error('offline');}};
  storage.handleAuthChange('SIGNED_OUT',null);
  await storage.timers.shift()();
  const event=storage.events.find(event=>event.type==='family-data-ready');
  assert.ok(event);
  assert.deepEqual(Object.keys(event.detail.people),['public']);
  assert.equal(event.detail.places.length,0);
});

test('a response started before logout cannot repopulate the page',async()=>{
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const storage=sharedContext({people:[{id:'secret',name:'Private',visibility:'family',content:{}}]},gate);
  const pending=storage.api.refreshSnapshot();
  storage.handleAuthChange('SIGNED_OUT',null);
  release();
  assert.equal(await pending,null);
  assert.equal(storage.events.filter(event=>event.type==='family-data-ready').length,0);
  assert.equal(storage.state.lastSnapshot,null);
});

test('source archive deduplicates citations and keeps every linked owner',()=>{
  const ctx=vm.createContext({
    PEOPLE:{anna:{name:'Anna',sources:['Träslöv (N) CI:4, Bild 1410 / Sida 267.']}},
    PLACES:[{id:'traslov',name:'Träslöv',sources:['Träslöv (N) CI:4, Bild 1410 / Sida 267.']}],
    EMIGRANT_BRANCHES:{},
    SOURCE_TYPE_LABELS:{church:'Kyrkobok',legal:'Juridik',census:'Census',press:'Press',family:'Familj',archive:'Arkiv',published:'Tryckt',digital:'Digital',other:'Övrigt'},
    routePersonUrl:id=>`/personer/${id}/`,routePlaceUrl:id=>`/gardar/${id}/`,
    emigrantPath:id=>`/emigranter/${id}/`,emigrantPersonPath:(branch,id)=>`/emigranter/${branch}/personer/${id}/`
  });
  loadFunctions(ctx,app,['normalizeSearchText','textItems','recordSources','sourceMaterialType','sourceArchiveRows']);
  const rows=ctx.sourceArchiveRows();
  assert.equal(rows.length,1);
  assert.equal(rows[0].type,'church');
  assert.deepEqual(Array.from(rows[0].owners,owner=>owner.kind).sort(),['person','place']);
});

test('source archive material types remain navigation labels, not evidence grades',()=>{
  const ctx=vm.createContext({normalizeSearchText:value=>String(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()});
  loadFunctions(ctx,app,['sourceMaterialType']);
  assert.equal(ctx.sourceMaterialType('Himle häradsrätt FIIb:3, bouppteckning 1762.'),'legal');
  assert.equal(ctx.sourceMaterialType('1920 U.S. Federal Census.'),'census');
  assert.equal(ctx.sourceMaterialType('Mormors handskrivna levnadsberättelse.'),'family');
  assert.equal(ctx.sourceMaterialType('Jane S. Copeland obituary, Legacy.'),'press');
});

test('generated source archive is a real static page and sitemap entry',()=>{
  const page=fs.readFileSync(path.join(root,'kallor/index.html'),'utf8');
  const sitemap=fs.readFileSync(path.join(root,'sitemap.xml'),'utf8');
  assert.match(page,/<body class="page-kallarkiv">/);
  assert.match(page,/class="source-card"/);
  assert.match(sitemap,/https:\/\/axels-slakt\.vercel\.app\/kallor\//);
});

test('discover selection is deterministic, balanced and duplicate free',()=>{
  const candidates=[
    ...Array.from({length:8},(_,index)=>({key:`person:${index}`,kind:'person',title:`Person ${index}`,score:index})),
    ...Array.from({length:4},(_,index)=>({key:`place:${index}`,kind:'place',title:`Place ${index}`,score:index})),
    ...Array.from({length:3},(_,index)=>({key:`media:${index}`,kind:'media',title:`Media ${index}`,score:index})),
    {key:'emigrant:1',kind:'emigrant',title:'Emigrant',score:10}
  ];
  const ctx=vm.createContext({
    DISCOVERY_KIND_LABELS:{person:'Person',place:'Place',media:'Media',emigrant:'Emigrant'},
    discoveryCandidates:()=>copy(candidates),Date
  });
  loadFunctions(ctx,app,['discoveryHash','discoverySelection']);
  const first=copy(ctx.discoverySelection('all',2,9,'2026-09-16'));
  const second=copy(ctx.discoverySelection('all',2,9,'2026-09-16'));
  assert.deepEqual(first,second);
  assert.equal(new Set(first.map(item=>item.key)).size,first.length);
  assert.deepEqual([...new Set(first.map(item=>item.kind))].sort(),['emigrant','media','person','place']);
  assert.ok(ctx.discoverySelection('place',0,9,'2026-09-16').every(item=>item.kind==='place'));
});

test('generated discover page contains archive links and is in the sitemap',()=>{
  const page=fs.readFileSync(path.join(root,'upptack/index.html'),'utf8');
  const sitemap=fs.readFileSync(path.join(root,'sitemap.xml'),'utf8');
  assert.match(page,/<body class="page-upptack">/);
  assert.match(page,/class="discover-feature"/);
  assert.match(page,/class="discover-card"/);
  assert.match(sitemap,/https:\/\/axels-slakt\.vercel\.app\/upptack\//);
});

test('generated pages use the grouped archive mega menu',()=>{
  const page=fs.readFileSync(path.join(root,'upptack/index.html'),'utf8');
  assert.match(page,/<details class="mega-menu">/);
  assert.match(page,/>Människor\s*</);
  assert.match(page,/>Platser och resor\s*</);
  assert.match(page,/>Material och belägg\s*</);
  ['/personarkiv/','/berattelser/','/slaktskap/','/gardar/','/kartresa/','/emigranter/','/galleri/','/kallor/'].forEach(url=>assert.match(page,new RegExp(`href="${url}"`)));
  assert.match(page,/data-lucide="chevron-down"/);
});

test('generated pages include the mobile navigation drawer and archive accordions',()=>{
  const page=fs.readFileSync(path.join(root,'upptack/index.html'),'utf8');
  assert.match(page,/id="mobileMenuClose"/);
  assert.match(page,/id="navBackdrop"/);
  assert.match(page,/body\.nav-open\{overflow:hidden\}/);
  assert.match(page,/width:min\(400px,calc\(100vw - 28px\)\)/);
  assert.equal((page.match(/data-mobile-mega-toggle/g)||[]).length,3);
  assert.match(page,/class="mega-column people open"/);
});

test('family contribution page is generated, indexed and linked from navigation',()=>{
  const page=fs.readFileSync(path.join(root,'familjebidrag/index.html'),'utf8');
  const sitemap=fs.readFileSync(path.join(root,'sitemap.xml'),'utf8');
  assert.match(page,/<body class="page-contribute">/);
  assert.match(page,/id="familyContributionForm"/);
  assert.match(page,/id="contributionEntitySearch"/);
  assert.match(page,/id="contributionFiles"[^>]*multiple/);
  assert.match(page,/data-nav="contribute"/);
  assert.match(sitemap,/https:\/\/axels-slakt\.vercel\.app\/familjebidrag\//);
});

test('family contribution entity search resolves the selected display label to a stable id',()=>{
  const fields={
    contributionEntityType:{value:'person'},
    contributionEntitySearch:{value:'Anna Andersson · även Anna Nilsson · född 1840 · Träslöv'},
    contributionEntityId:{value:''}
  };
  const ctx=vm.createContext({
    PEOPLE:{anna_1840:{name:'Anna Andersson',aliases:['Anna Nilsson'],born:'1840',place:'Träslöv'}},
    PLACES:[],document:{getElementById:id=>fields[id]||null},
    personAliases:person=>person.aliases||[],placeAliases:place=>place.aliases||[],
    normalizeSearchText:value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()
  });
  loadFunctions(ctx,app,['contributionEntities','matchContributionEntity']);
  const result=ctx.matchContributionEntity();
  assert.equal(result.id,'anna_1840');
  assert.equal(fields.contributionEntityId.value,'anna_1840');
});

test('family contribution migration keeps submissions and files private for moderation',()=>{
  const migration=fs.readFileSync(path.join(root,'supabase/migrations/008_family_contributions.sql'),'utf8');
  assert.match(migration,/create table if not exists public\.family_contributions/);
  assert.match(migration,/alter table public\.family_contributions enable row level security/);
  assert.match(migration,/status text not null default 'pending'/);
  assert.match(migration,/'family-contributions',[\s\S]*false,[\s\S]*15728640/);
  assert.match(migration,/editors read family contribution files/);
  assert.doesNotMatch(migration,/public reads family contributions/i);
});

test('family contribution API and admin moderation queue are wired together',()=>{
  const shared=fs.readFileSync(path.join(root,'shared-data.js'),'utf8');
  const admin=fs.readFileSync(path.join(root,'admin/admin.js'),'utf8');
  const adminPage=fs.readFileSync(path.join(root,'admin/index.html'),'utf8');
  assert.match(shared,/async function submitFamilyContribution/);
  assert.match(shared,/async function contributionAttachmentUrls/);
  assert.match(shared,/async function reviewFamilyContribution/);
  assert.match(admin,/function renderContributions/);
  assert.match(admin,/data-review-contribution/);
  assert.match(adminPage,/data-route="contributions"/);
});

test('editor approval migration reserves archive publishing and review for administrators',()=>{
  const migration=fs.readFileSync(path.join(root,'supabase/migrations/009_editor_approval_workflow.sql'),'utf8');
  assert.match(migration,/create policy "admins manage people"[\s\S]*public\.is_admin\(\)/);
  assert.match(migration,/create policy "admins manage places"[\s\S]*public\.is_admin\(\)/);
  assert.match(migration,/create policy "admins review changes"[\s\S]*public\.is_admin\(\)/);
  assert.match(migration,/submitted_by = auth\.uid\(\) or public\.is_admin\(\)/);
  assert.match(migration,/publish_status = 'draft'[\s\S]*visibility = 'private'/);
  assert.doesNotMatch(migration,/create policy "editors manage people"/);
});

test('admin interface contains editor invitations and a detailed approval queue',()=>{
  const edgeFunction=fs.readFileSync(path.join(root,'supabase/functions/invite-editor/index.ts'),'utf8');
  assert.match(shared,/async function inviteEditor/);
  assert.match(shared,/role !== 'admin'[\s\S]*change_requests/);
  assert.match(admin,/id="inviteEditorForm"/);
  assert.match(admin,/function changeReviewCard/);
  assert.match(admin,/Godkänn och publicera/);
  assert.match(edgeFunction,/inviteUserByEmail/);
  assert.match(edgeFunction,/profile\?\.role !== "admin"/);
});

test('Valagården shows its sourced approximate 1706 location without altering map coordinates', () => {
  const ctx = vm.createContext({});
  loadFunctions(ctx, app, ['historicalPlaceLocationHTML']);
  const section = ctx.historicalPlaceLocationHTML('wahlagarden', 3);
  assert.match(section, /<h3[^>]*>Gårdsläget 1706<\/h3>/);
  assert.match(section, /ungefär 100 meter söder om Trädlyckevägen/);
  assert.match(section, /M70-15:1/);
  assert.match(section, /varberg\.se\/download/);
  assert.match(section, /<img[^>]+alt="Handritad karta/);
  assert.match(section, /figur 2 i Varbergs kommuns utredning/);
  const image = fs.readFileSync(path.join(root, 'assets/maps/traslov-valagarden-1706.webp'));
  assert.equal(image.toString('ascii', 8, 12), 'WEBP');
  assert.match(section, /varken dagens fastighetsgränser eller när släkten bodde där/);
  assert.equal(ctx.historicalPlaceLocationHTML('skultagarden', 3), '');
  const generated = fs.readFileSync(path.join(root, 'gardar/wahlagarden-valagarden-jon-nilsgard/index.html'), 'utf8');
  assert.ok(generated.includes(ctx.historicalPlaceLocationHTML('wahlagarden', 2)));
  assert.match(app, /historicalPlaceLocationHTML\(place\.id, 3\)/);
});

test('Beechwood Flats is sourced and linked from the two historical person records', () => {
  const albin = 'johan_albin_bengtsson', anna = 'anna_benson_chicago';
  const unitId = 'u_johan_albin_bengtsson';
  const ctx=appContext(snapshot({[albin]:{name:'Johan Albin Bengtsson'}},[
    {id:unitId,persons:[albin],children:[],gen:4}
  ]));
  ctx.addChicagoResidenceRecords();
  ctx.addChicagoResidenceRecords();
  assert.equal(ctx.PARTNER[albin],anna);
  assert.equal(ctx.PARTNER[anna],albin);
  assert.deepEqual(copy(ctx.UNITS[0].persons),[albin,anna]);
  assert.equal(ctx.PEOPLE[anna].born,undefined);
  assert.match(ctx.chicagoResidenceHTML(albin,0),/johan-albin-bengtsson\/#boendehistorik/);
  assert.match(ctx.chicagoResidenceHTML(anna,3),/johan-albin-bengtsson\/#boendehistorik/);
  assert.equal(ctx.chicagoResidenceHTML('another-person',3),'');
  for(const [id,slug] of [[albin,'johan-albin-bengtsson'],[anna,'anna-benson']]){
    const html = fs.readFileSync(path.join(root,'personer',slug,'index.html'),'utf8');
    assert.ok(html.includes(ctx.chicagoResidenceHTML(id,2)));
    assert.match(html,/hyde-park-sanborn-1926\.webp/);
    assert.match(html,/annualreviews\.org.*figur 2/);
    assert.match(html,/Anna uppgav samma bostad ett år tidigare/);
  }
  ctx.applySharedSnapshot({...snapshot(),deleted:{people:[anna],places:[]}});
  assert.equal(ctx.PEOPLE[anna],undefined);
  assert.doesNotMatch(ctx.chicagoResidenceHTML(albin,3),/anna-benson\/#boendehistorik/);
});

test('American photo evidence keeps portraits and the Benson family photograph separate', () => {
  const block = app.split('// BEGIN EMIGRANT PHOTO EVIDENCE')[1].split('// END EMIGRANT PHOTO EVIDENCE')[0];
  const ctx=vm.createContext({escapeHtml:value=>String(value).replaceAll('&','&amp;')});
  vm.runInContext(block,ctx);
  const dwight = 'dwight_william_bischel_1928', elinor = 'elinor_liane_bischel_1932';
  for(const [id,slug] of [[dwight,'dwight-william-bischel'],[elinor,'elinor-liane-bischel']]){
    const html = fs.readFileSync(path.join(root,'emigranter','nils-johan-bengtsson','personer',slug,'index.html'),'utf8');
    assert.ok(html.includes(ctx.emigrantPhotoEvidenceHTML(id,2)));
    assert.match(ctx.emigrantPhotoEvidenceHTML(id,3),/<img[^>]+src="\/assets\/emigranter\//);
    const image=ctx.emigrantPhotoEvidence(id).image;
    assert.equal(fs.readFileSync(path.join(root,'assets','emigranter',image)).subarray(0,2).toString('hex'),'ffd8');
  }
  const slugs = ['ida-johnson-benson','esther-benson-sholeen','edna-benson-weltner','alice-victoria-benson-bischel','carl-richard-sholeen','edward-b-weltner','dwight-william-bischel'];
  for(const slug of slugs){
    const html = fs.readFileSync(path.join(root,'emigranter','nils-johan-bengtsson','personer',slug,'index.html'),'utf8');
    assert.match(html,/id="benson-familjefoto"/);
    assert.match(html,/Woodlawn i Chicago/);
    assert.match(html,/Sholeenfamiljens samling/);
    assert.doesNotMatch(html,/Fotot har inte granskats/);
  }
  assert.equal(ctx.emigrantBensonFamilyPhotoHTML('another-person',2),'');
  assert.match(ctx.emigrantBensonFamilyPhotoHTML(dwight,3),/<h3.*troligen 1929/);
  assert.equal(fs.readFileSync(path.join(root,'assets','emigranter','benson-familjen-chicago-omkring-1929.jpg')).subarray(0,2).toString('hex'),'ffd8');
  assert.match(ctx.emigrantPhotoEvidenceHTML('carl_richard_sholeen_1928',3),/tredje från vänster/);
  assert.doesNotMatch(ctx.emigrantPhotoEvidenceHTML('carl_richard_sholeen_1928',3),/<img/);
  assert.equal(ctx.emigrantPhotoEvidenceHTML('another-person',3),'');
  assert.deepEqual(copy(ctx.emigrantPhotoTimeline({timeline:[['1928','Birth'],['1950','Later']]},dwight)).map(row=>row[0]),['1928','1946','1950']);
});

test('American person cards show primary links without adding speculative relatives', () => {
  const branch = 'emigranter/nils-johan-bengtsson/personer';
  const page = slug => fs.readFileSync(path.join(root, branch, slug, 'index.html'), 'utf8');
  assert.match(page('alice-victoria-benson-bischel'), /Bay City i Michigan under andra världskriget/);
  assert.match(page('dwight-william-bischel'), /september 1946/);
  assert.match(page('dwight-william-bischel'), /href="https:\/\/www.galenacenterforthearts.org\/artists\/dwight-bischel"/);
  assert.match(page('elinor-liane-bischel'), /1962-02-21/);
  assert.match(page('elinor-liane-bischel'), /vafa-pf2s.json\?data_year=1962&amp;stfileno=15543/);
  assert.match(page('adolph-e-weltner'), /23 februari 1959/);
  assert.match(page('edna-benson-weltner'), /FR-1959-07-23.pdf#page=48/);
  assert.match(page('edward-b-weltner'), /investment trusts/);
  const john = page('john-william-sholeen');
  assert.match(john, /Cochran Chapel/);
  assert.match(john, /Wheeler-Stefoniak/);
  assert.doesNotMatch(john, /Derek|Gregg/);
});

test('Nygård contextual archive records preserve cautious provenance and primary source links',()=>{
  const farm=fs.readFileSync(path.join(root,'gardar/nygard/index.html'),'utf8');
  const marten=fs.readFileSync(path.join(root,'personer/marten-andersson/index.html'),'utf8');
  const vala=fs.readFileSync(path.join(root,'gardar/wahlagarden-valagarden-jon-nilsgard/index.html'),'utf8');
  const klock=fs.readFileSync(path.join(root,'gardar/klockaregarden/index.html'),'utf8');
  const karl=fs.readFileSync(path.join(root,'personer/karl-oskar-bengtsson/index.html'),'utf8');
  assert.match(farm,/M70-12:1/);
  assert.match(farm,/ca 1703/);
  assert.match(farm,/ca 1706/);
  assert.match(farm,/NMA\.0088209/);
  assert.match(farm,/NMA\.0088210/);
  assert.match(farm,/C0011624_00105/);
  assert.match(farm,/8 februari 1719/);
  assert.match(farm,/inte belägg för Mårtens födelsehus/);
  assert.match(marten,/href="\/gardar\/nygard\/"/);
  assert.match(marten,/nygard-boberg-0088210\.jpg/);
  assert.match(vala,/61058519/);
  assert.match(vala,/Ingen personrad/);
  assert.match(klock,/M1:305/);
  assert.match(karl,/QVSL-XQWV/);
  assert.match(karl,/2724221/);
  assert.match(karl,/inte säkert identifierad/);
  for(const name of ['nygard-1721-blad-1.jpg','nygard-1721-blad-2.jpg','nygard-boberg-0088209.jpg','nygard-boberg-0088210.jpg']) {
    assert.ok(fs.existsSync(path.join(root,'assets',name)),name);
    assert.match(farm,new RegExp(name.replace('.','\\.')));
  }
});

test('Valagården 1706 names original-source holders without assigning family relationships',()=>{
  const html=fs.readFileSync(path.join(root,'gardar/wahlagarden-valagarden-jon-nilsgard/index.html'),'utf8');
  assert.match(html,/Swen Andersson/);
  assert.match(html,/Anders Persson/);
  assert.match(html,/preliminärt läst/);
  assert.match(html,/arkivkopia.se-lms-M70-15.1/);
  assert.match(html,/valagarden-1706-original.jpg/);
  assert.match(html,/valagarden-1706-abor.jpg/);
  assert.doesNotMatch(html,/De kan vara de två åborna 1706/);
  assert.match(html,/ingen släktkoppling till .*Mårten Andersson.* är belagd/);
});

test('Valagården public source gallery survives an older shared row without replacing its family photo',()=>{
  const dataContext=vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(root,'data.js'),'utf8')+'\nglobalThis.vala=PLACES.find(place=>place.id==="wahlagarden");',dataContext);
  const vala=copy(dataContext.vala);
  const archive=vala.archiveImages;
  assert.equal(archive.length,15);
  const ctx=appContext(snapshot({},[],[vala]));
  ctx.PERSON_PLACEHOLDER='/assets/person-placeholder.svg';
  vm.runInContext("const IMAGE_CATEGORY_LABELS={person:'Personporträtt',document:'Dokument',object:'Föremål',place:'Gård eller plats'};",ctx);
  loadFunctions(ctx,app,['normalizeImageCategory','inferImageCategory','imagePersonIds','parseImageValue','normalizedImages']);
  ctx.applySharedSnapshot(snapshot({},[],[{id:'wahlagarden',name:vala.name,visibility:'public',images:[{src:'/family.jpg',caption:'Valagården sep 2024'},archive[0]]}]));
  const sharedPlace=ctx.PLACES.find(row=>row.id==='wahlagarden');
  const rows=copy(ctx.normalizedImages(sharedPlace));
  assert.equal(rows.length,16);
  assert.equal(rows[0].src,'/family.jpg');
  assert.equal(rows.filter(row=>row.src===archive[0].src).length,1);
  const farm=fs.readFileSync(path.join(root,'gardar/wahlagarden-valagarden-jon-nilsgard/index.html'),'utf8');
  const gallery=fs.readFileSync(path.join(root,'galleri/index.html'),'utf8');
  for(const image of archive){
    assert.ok(fs.existsSync(path.join(root,image.src)), image.src);
    assert.ok(farm.includes(image.src),image.src);
    assert.ok(gallery.includes(image.src),image.src);
  }
  assert.match(farm,/Miljöbild av Nedregården, inte foto av Valagården/);
});

test('Valagården family residence timeline separates evidence and proposed ancestors',()=>{
  const dataContext=vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(root,'data.js'),'utf8')+'\nglobalThis.vala=PLACES.find(place=>place.id==="wahlagarden");globalThis.people=PEOPLE;globalThis.direct=DIRECT_HEIRS;globalThis.refresh=applyValagardenResearch20261231;',dataContext);
  const {vala,people,direct}=dataContext;
  assert.equal(people.marten_andersson_1701.parents.length,0);
  assert.equal(people.anders_persson_valagarden.children.length,0);
  assert.equal(people.karin_borgesdotter_valagarden.children.length,0);
  assert.ok(!direct.has('borge_nilsson_valagarden'));
  assert.ok(!direct.has('karin_borgesdotter_valagarden'));
  assert.ok(!direct.has('anders_persson_valagarden'));
  assert.match(vala.residenceTimeline[0][1],/Mårten Andersson/);
  assert.match(vala.residenceTimeline.at(-1)[0],/nutid/);
  assert.ok(vala.residenceTimeline.every(([,line])=>!line.includes('Börge Andersson')&&!line.includes('Anders Larsson')&&!line.includes('Sven Andersson')));
  assert.match(vala.possibleFamilyResidenceTimeline[0][1],/inte bevisat/);
  const copyBefore=JSON.stringify(vala.residenceTimeline);
  // An older database row can still carry its own archiveImages field.
  const olderGallery=vala.archiveImages.filter(image=>!image.src.includes('valagarden-flygfoto'));
  vala.archiveImages=[...olderGallery,{src:'/independent-source.jpg',caption:'Ytterligare arkivbild',category:'document'}];
  vala.historicalPhotoResearch=[];
  dataContext.refresh();
  assert.equal(vala.archiveImages.length,16);
  assert.equal(vala.historicalPhotoResearch.length,2);
  assert.ok(vala.archiveImages.some(image=>image.src==='/independent-source.jpg'));
  vala.archiveImages=olderGallery;
  vala.story=['Äldre redigerad berättelse']; vala.facts=[]; vala.timeline=[]; vala.sources=[];
  dataContext.refresh();dataContext.refresh();
  assert.ok(vala.story.includes('Äldre redigerad berättelse'));
  assert.equal(vala.story.filter(line=>line.includes('första säkra mantalsposten')).length,1);
  assert.equal(JSON.stringify(vala.residenceTimeline),copyBefore);
  assert.equal(vala.archiveImages.length,15);
  const html=fs.readFileSync(path.join(root,'gardar/wahlagarden-valagarden-jon-nilsgard/index.html'),'utf8');
  assert.match(html,/id="boendehistorik"/);
  assert.match(html,/Möjligt äldre släktled \(ännu inte bevisat\)/);
  assert.match(html,/A0006211_00359/);
  for(const slug of ['borge-nilsson-valagarden','karin-borgesdotter-valagarden','gunnil-borgesdotter-valagarden','anders-persson-valagarden']){
    const personPath=path.join(root,'personer',slug,'index.html');
    assert.ok(fs.existsSync(personPath),slug);
    assert.match(fs.readFileSync(personPath,'utf8'),/Källor/);
  }
});


test('Valagården historical aerial images preserve attribution and candidate links without republishing them',()=>{
  const farm=fs.readFileSync(path.join(root,'gardar/wahlagarden-valagarden-jon-nilsgard/index.html'),'utf8');
  for(const year of ['1963','1976']){
    const src=`/assets/maps/valagarden/valagarden-flygfoto-${year}.jpg`;
    assert.ok(fs.existsSync(path.join(root,src)));
    assert.match(farm,new RegExp(`${year} – Valagården från luften`));
    assert.ok(farm.includes(src));
  }
  assert.match(farm,/Datakälla Lantmäteriets Min karta/);
  assert.match(farm,/©Lantmäteriet/);
  assert.match(farm,/beskuret skärmklipp, CC BY 4\.0/);
  assert.match(farm,/creativecommons\.org\/licenses\/by\/4\.0/);
  assert.match(farm,/historiska-fonstret/);
  assert.match(farm,/ASA 4655 21 \(1950–1957\) – sannolikt Valagården/);
  assert.match(farm,/ASA 4655 23 \(1950–1957\) – möjlig andra vinkel/);
  assert.match(farm,/Äldre flygnegativ – ännu inte identifierade/);
  assert.match(farm,/href="https:\/\/www\.flygfotohistoria\.se\/bilder\/184494\?album_id=4770"/);
  assert.match(farm,/href="https:\/\/www\.flygfotohistoria\.se\/bilder\/186446\?album_id=4770"/);
  assert.doesNotMatch(farm,/src="https:\/\/[^" ]*flygfotohistoria/);
  assert.doesNotMatch(farm,/Valagårdsgatan 12|Stallet 4/);
});

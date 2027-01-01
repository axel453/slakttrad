import fs from "node:fs";
import vm from "node:vm";

const SITE_URL = (process.env.SITE_URL || "https://axels-slakt.vercel.app").replace(/\/+$/, "");
const ROOT = new URL("../", import.meta.url);
const template = fs.readFileSync(new URL("index.html", ROOT), "utf8");

function escapeHtml(value){
  return String(value ?? "").replace(/[&<>"']/g, char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
}
function slugifyUrl(value){
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase()
    .replace(/å/g,"a").replace(/ä/g,"a").replace(/ö/g,"o")
    .replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"") || "sida";
}
function nameKey(value){
  return String(value || "").trim().normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLocaleLowerCase("sv");
}
function uniqueNames(values,primaryName=""){
  const primaryKey=nameKey(primaryName),seen=new Set();
  return values.flatMap(value=>Array.isArray(value)?value:[value]).map(value=>String(value||"").trim()).filter(value=>{
    const key=nameKey(value);if(!key||key===primaryKey||seen.has(key))return false;seen.add(key);return true;
  });
}
function personAliases(person){const explicit=Array.isArray(person?.aliases)?person.aliases:[];return uniqueNames(explicit.length?explicit:[person?.alt||""],person?.name);}
function placeAliases(place){return uniqueNames(place?.aliases||[],place?.name);}

// Evaluate only the curated historical record and renderer block, not the browser app.
const browserSource = fs.readFileSync(new URL("app.js", ROOT), "utf8");
const chicagoResidenceCode = browserSource.split("// BEGIN CHICAGO RESIDENCE RECORDS")[1]?.split("// END CHICAGO RESIDENCE RECORDS")[0];
const emigrantPhotoCode = browserSource.split("// BEGIN EMIGRANT PHOTO EVIDENCE")[1]?.split("// END EMIGRANT PHOTO EVIDENCE")[0];
if(!emigrantPhotoCode) throw new Error("Missing emigrant photo evidence");
if(!chicagoResidenceCode) throw new Error("Missing Chicago residence records");
const code = fs.readFileSync(new URL("data.js", ROOT), "utf8") + "\n" +
  fs.readFileSync(new URL("emigrants.js", ROOT), "utf8") +
  "\n" + chicagoResidenceCode + "\naddChicagoResidenceRecords();" +
  "\n" + emigrantPhotoCode + "\nglobalThis.escapeHtml = __escapeHtml;" +
  "\nglobalThis.__siteData = { PEOPLE, PLACES, PARTNER, DIRECT_HEIRS, EMIGRANT_BRANCHES, chicagoResidenceHTML, emigrantPhotoEvidence, emigrantPhotoTimeline, emigrantPhotoEvidenceHTML, emigrantSourceLinksHTML, emigrantBensonFamilyPhotoHTML, BENSON_FAMILY_PHOTO_IDS };";
const context = {__escapeHtml:escapeHtml};
vm.runInNewContext(code, context, {filename:"data.js"});
const { PEOPLE, PLACES, PARTNER, EMIGRANT_BRANCHES, chicagoResidenceHTML, emigrantPhotoEvidence, emigrantPhotoTimeline, emigrantPhotoEvidenceHTML, emigrantSourceLinksHTML, emigrantBensonFamilyPhotoHTML, BENSON_FAMILY_PHOTO_IDS } = context.__siteData;

function personSlug(id){
  const person = PEOPLE[id];
  const stableName = person?.slug || person?.name || id;
  const base = slugifyUrl(stableName);
  const same = Object.keys(PEOPLE).filter(personId=>slugifyUrl(PEOPLE[personId]?.slug || PEOPLE[personId]?.name) === base);
  return same.length <= 1 ? base : slugifyUrl(`${person.name}-${person.born || id}`);
}
function placeSlug(place){
  const stableName = place.slug || place.name;
  const base = slugifyUrl(stableName);
  const same = PLACES.filter(row=>slugifyUrl(row.slug || row.name) === base);
  return same.length <= 1 ? base : slugifyUrl(`${place.name}-${place.area || place.id}`);
}
function personUrl(id){ return `/personer/${personSlug(id)}/`; }
function storyUrl(id){ return `/berattelser/?person=${encodeURIComponent(personSlug(id))}`; }
function placeUrl(place){ return `/gardar/${placeSlug(place)}/`; }
function emigrantUrl(id){ return `/emigranter/${EMIGRANT_BRANCHES[id]?.slug || personSlug(id)}/`; }
function emigrantPersonUrl(branchId,personId){
  const person=EMIGRANT_BRANCHES[branchId]?.people?.[personId];
  return `${emigrantUrl(branchId)}personer/${person?.slug || slugifyUrl(person?.name || personId)}/`;
}
function sourceKey(value){return nameKey(value).replace(/[^a-z0-9]+/g," ").trim();}
function textItems(value){
  if(!value)return [];
  if(typeof value==="string")return value.split(/\n+/).map(row=>row.trim()).filter(Boolean);
  if(!Array.isArray(value))return [];
  return value.map(item=>typeof item==="string"?item.trim():Array.isArray(item)?item.filter(Boolean).join(": "):item&&typeof item==="object"?item.text||item.title||item.label||item.caption||"":"").filter(Boolean);
}
function recordSources(record){
  const explicit=textItems(record.sources);
  if(explicit.length)return explicit;
  return (record.facts||[]).filter(([key])=>/källa|kyrkbok|födelsenotis|dödnotis|bouppteckning|husförhör|mantals|grav|begrav/i.test(key)).map(([key,value])=>`${key}: ${value}`);
}
const SOURCE_TYPE_LABELS={church:"Kyrkobok",legal:"Bouppteckning och juridik",census:"Folkräkning och register",press:"Tidning och dödsruna",family:"Familjematerial",archive:"Arkivhandling",published:"Tryckt och sekundär källa",digital:"Digital källa",other:"Övrigt"};
function sourceMaterialType(citation,context=""){
  const text=sourceKey(`${citation} ${context}`);
  if(/familj|slaktblad|handskriv|levnadsberattelse|gardanteckning|familjehistoria/.test(text))return "family";
  if(/kyrkobok|kyrkoarkiv|fodelsebok|dopbok|dodbok|begravningsbok|husforhor|forsamlingsbok|vigselnotis|fodelsenotis|dodsnotis|bethel.*(?:church|forsamling|medlemsregister)|\b(?:ai|aii|bi|ci|di|ei)\s*\d+\b/.test(text))return "church";
  if(/bouppteck|arvskifte|haradsratt|domstol|skuldebrev|lagfart|arrendekontrakt|juridisk|federal register/.test(text))return "legal";
  if(/census|folk(?:rakning|bokforing)|befolkningsregister/.test(text))return "census";
  if(/obituar|dodsrun|tidning|newspaper|tribune|funeral|legacy|nekrolog/.test(text))return "press";
  if(/riksarkiv|arkivdigital|originalhandling|originalbrev|originalutdrag|originalsid|mantalslangd|arkivfil|bild \d+|sida \d+|\.heic|masterfil|master \d|slaktforskningslogg/.test(text))return "archive";
  if(/bok |antavla|matrikel|tryckt|sekundar|historik|foreningsmaterial|professionell biografi/.test(text))return "published";
  if(/https?:|familysearch|ancestry|myheritage|google patents|offentlig profil|webb|digital/.test(text))return "digital";
  return "other";
}
function sourceCitationHTML(value){
  const text=String(value||""),pattern=/https?:\/\/[^\s<]+/g;let html="",cursor=0,match;
  while((match=pattern.exec(text))){const full=match[0],url=full.replace(/[.,;:!?)}\]]+$/g,""),suffix=full.slice(url.length);html+=escapeHtml(text.slice(cursor,match.index));html+=`<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(url)}</a>${escapeHtml(suffix)}`;cursor=match.index+full.length;}
  return html+escapeHtml(text.slice(cursor));
}
function sourceArchiveItems(){
  const rows=new Map();
  const add=(citation,owner,context="")=>{const text=String(citation||"").trim(),key=sourceKey(text);if(!key)return;if(!rows.has(key))rows.set(key,{citation:text,type:sourceMaterialType(text,context),owners:[],contexts:[]});const row=rows.get(key),ownerKey=`${owner.kind}:${owner.url}`;if(!row.owners.some(item=>`${item.kind}:${item.url}`===ownerKey))row.owners.push(owner);if(context&&!row.contexts.includes(context))row.contexts.push(context);};
  Object.entries(PEOPLE).forEach(([id,person])=>recordSources(person).forEach(citation=>add(citation,{kind:"person",name:person.name,url:personUrl(id)})));
  PLACES.forEach(place=>recordSources(place).forEach(citation=>add(citation,{kind:"place",name:place.name,url:placeUrl(place)})));
  Object.entries(EMIGRANT_BRANCHES).forEach(([branchId,branch])=>{const root=PEOPLE[branch.rootPersonId],branchName=`${root?.name||branch.branchLabel||"Emigrant"}s emigrantgren`;textItems(branch.sources).forEach(citation=>add(citation,{kind:"emigrant",name:branchName,url:emigrantUrl(branchId)}));(branch.sourceGroups||[]).forEach(group=>textItems(group.items).forEach(citation=>add(citation,{kind:"emigrant",name:branchName,url:emigrantUrl(branchId)},group.title||"")));Object.entries(branch.people||{}).forEach(([personId,person])=>textItems(person.sources).forEach(citation=>add(citation,{kind:"person",subtype:"emigrant",name:person.name,url:emigrantPersonUrl(branchId,personId)})));});
  return [...rows.values()].map(row=>({...row,owners:row.owners.sort((a,b)=>a.name.localeCompare(b.name,"sv"))})).sort((a,b)=>SOURCE_TYPE_LABELS[a.type].localeCompare(SOURCE_TYPE_LABELS[b.type],"sv")||a.citation.localeCompare(b.citation,"sv"));
}
function escapeRegExp(value){ return String(value).replace(/[.*+?^${}()|[\]\\]/g,"\\$&"); }
function referenceVariants(value){
  const name = String(value || "").trim(); if(!name) return [];
  const variants = new Set([name]);
  [...name.matchAll(/([\p{L}-]+)\s*\/\s*([\p{L}-]+)/gu)].forEach(match=>{
    variants.add(name.replace(match[0],match[1]).replace(/\s+/g," "));
    variants.add(name.replace(match[0],match[2]).replace(/\s+/g," "));
    variants.add(name.replace(match[0],`${match[1]} eller ${match[2]}`).replace(/\s+/g," "));
  });
  [...variants].forEach(variant=>{ const words=variant.split(/\s+/); if(words.length>=3) variants.add(`${words[0]} ${words.at(-1)}`); });
  return [...variants].filter(variant=>variant.length>=4);
}
function entityTargets(){
  const rows = new Map();
  const add = (alias,target)=>{
    const key=alias.toLocaleLowerCase('sv');
    if(!rows.has(key)) rows.set(key,{alias,target});
    else if(rows.get(key)?.target?.id!==target.id || rows.get(key)?.target?.type!==target.type) rows.set(key,null);
  };
  Object.entries(PEOPLE).filter(([,person])=>person.autoLink !== false).forEach(([id,person])=>{
    [person.name,...(person.formerNames||[])].flatMap(referenceVariants).forEach(alias=>add(alias,{type:"person",id,label:person.name,replaceLabel:true}));
    personAliases(person).flatMap(referenceVariants).filter(alias=>alias.includes(" ")).forEach(alias=>add(alias,{type:"person",id,label:person.name,replaceLabel:false}));
  });
  PLACES.forEach(place=>{
    [place.name,...(place.formerNames||[])].flatMap(referenceVariants).forEach(alias=>add(alias,{type:"place",id:place.id,label:place.name,replaceLabel:true}));
    placeAliases(place).flatMap(referenceVariants).forEach(alias=>add(alias,{type:"place",id:place.id,label:place.name,replaceLabel:false}));
  });
  return [...rows.values()].filter(Boolean).sort((a,b)=>b.alias.length-a.alias.length);
}
const ENTITY_TARGETS = entityTargets();
function linkEntities(value){
  const text=String(value??""); if(!text||!ENTITY_TARGETS.length) return escapeHtml(text);
  const lookup=new Map(ENTITY_TARGETS.map(row=>[row.alias.toLocaleLowerCase('sv'),row.target]));
  const re=new RegExp(`(^|[^\\p{L}\\p{N}])(${ENTITY_TARGETS.map(row=>escapeRegExp(row.alias)).join("|")})(?=$|[^\\p{L}\\p{N}])`,"giu");
  let cursor=0,html="",match;
  while((match=re.exec(text))){
    const start=match.index+match[1].length; html+=escapeHtml(text.slice(cursor,start));
    const target=lookup.get(match[2].toLocaleLowerCase('sv')); const label=target?.replaceLabel?target.label:match[2];
    if(target?.type==="person") html+=`<a class="entity-link" href="${personUrl(target.id)}">${escapeHtml(label)}</a>`;
    else if(target?.type==="place") html+=`<a class="entity-link place-reference" href="${placeUrl(PLACES.find(place=>place.id===target.id))}">${escapeHtml(label)}</a>`;
    else html+=escapeHtml(match[2]);
    cursor=start+match[2].length;
  }
  return html+escapeHtml(text.slice(cursor));
}

function setHead(html, {title,description,path,jsonLd}){
  return html
    .replace("<meta charset=\"UTF-8\">", "<meta charset=\"UTF-8\">\n<base href=\"/\">")
    .replace(/<title>.*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escapeHtml(description)}">`)
    .replace(/<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${escapeHtml(title)}">`)
    .replace(/<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${escapeHtml(description)}">`)
    .replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${SITE_URL}${path}">`)
    .replace('<script id="structuredData" type="application/ld+json"></script>', `<script id="structuredData" type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g,"\\u003c")}</script>`);
}
function listLinks(ids, emptyText){
  const valid = ids.filter(id=>PEOPLE[id]);
  if(!valid.length) return `<p class="detail-empty">${escapeHtml(emptyText)}</p>`;
  return `<div class="detail-link-grid">${valid.map(id=>`<a class="detail-link-card" href="${personUrl(id)}"><span class="detail-link-title">${escapeHtml(PEOPLE[id].name)}</span><span class="detail-link-meta">${escapeHtml([PEOPLE[id].born,PEOPLE[id].role].filter(Boolean).join(" · "))}</span></a>`).join("")}</div>`;
}
function factsList(rows){
  if(!rows.length) return '<p class="detail-empty">Ingen faktaruta är inlagd ännu.</p>';
  return `<ul class="detail-facts">${rows.map(([label,value])=>`<li><span class="k">${escapeHtml(label)}</span><span class="v">${linkEntities(value)}</span></li>`).join("")}</ul>`;
}
function timelineList(rows){
  if(!rows?.length) return '<p class="detail-empty">Ingen tidslinje är inlagd ännu.</p>';
  return `<ol class="detail-timeline">${rows.map(([date,text])=>`<li><span class="tl-y">${escapeHtml(date)}</span><span class="tl-t">${linkEntities(text)}</span></li>`).join("")}</ol>`;
}
function evidenceList(items, uncertain=false){
  if(!items?.length) return '<p class="detail-empty">Inga uppgifter inlagda ännu.</p>';
  return `<ul class="evidence-list">${items.map(item=>`<li class="evidence-item${uncertain ? " uncertain" : ""}">${!uncertain && /https?:\/\/[^\s<]+/.test(item) ? sourceCitationHTML(item) : linkEntities(item)}</li>`).join("")}</ul>`;
}
const IMAGE_CATEGORY_LABELS={person:"Personporträtt",document:"Dokument",object:"Föremål",place:"Gård eller plats"};
function normalizeImageCategory(value,fallback=""){
  const category=String(value||"").trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(IMAGE_CATEGORY_LABELS,category)?category:fallback;
}
function inferImageCategory(caption,src,fallback=""){
  const text=`${caption||""} ${src||""}`.toLocaleLowerCase("sv");
  if(/dokument|kyrkbok|bouppteck|betyg|signatur|attest|intyg|kontrakt|lagfart|mantals|husförhör|födelsenotis|dödnotis|vigselnotis|census|obituary|passagerarlista|tidningsurklipp/.test(text))return "document";
  if(/föremål|smycke|ring|medalj|verktyg|redskap|möbel|bibel|postilla/.test(text))return "object";
  return fallback;
}
function imagePersonIds(item){
  return [...new Set([item?.personIds,item?.taggedPersonIds].flatMap(ids=>Array.isArray(ids)?ids:String(ids||"").split(",")).map(id=>String(id||"").trim()).filter(Boolean))];
}
function parseImageValue(item,fallback=""){
  if(typeof item === "string"){
    const parts=item.split("|").map(part=>part.trim()),src=parts.shift()||"";let personIds=[];
    if(/^tags?:/i.test(parts.at(-1)||""))personIds=[...new Set(parts.pop().replace(/^tags?:/i,"").split(",").map(id=>id.trim()).filter(Boolean))];
    const category=normalizeImageCategory(parts.at(-1));
    if(category)parts.pop();
    const caption=parts.join(" | ").trim();
    return {src,caption,category:category||inferImageCategory(caption,src,fallback),...(personIds.length?{personIds}:{})};
  }
  const src=item?.src||item?.url||"",caption=item?.caption||item?.alt||"";
  const personIds=imagePersonIds(item);
  return {src,caption,category:normalizeImageCategory(item?.category||item?.type)||inferImageCategory(caption,src,fallback),...(personIds.length?{personIds}:{})};
}
function galleryImages(record, includeProfile=false){
  const fallback=includeProfile?"person":"place";
  const items=(record.images||[]).map(item=>parseImageValue(item,fallback)).filter(item=>item.src);
  (record.archiveImages||[]).map(item=>parseImageValue(item,fallback)).forEach(item=>{if(item.src&&!items.some(row=>row.src===item.src))items.push(item);});
  const profile=record.photo||record.image;
  if(includeProfile&&profile&&!/person-placeholder\.svg$/i.test(profile)&&!items.some(item=>item.src===profile)) items.unshift({src:profile,caption:`Porträtt av ${record.name||"personen"}`,category:"person"});
  return items;
}
function personGalleryImages(personId){
  const person=PEOPLE[personId];if(!person)return [];
  const rows=galleryImages(person,true);
  Object.entries(PEOPLE).forEach(([ownerId,record])=>{if(ownerId!==personId)galleryImages(record).forEach(image=>{if(imagePersonIds(image).includes(personId))rows.push(image);});});
  PLACES.forEach(place=>galleryImages(place).forEach(image=>{if(imagePersonIds(image).includes(personId))rows.push(image);}));
  const merged=new Map();rows.forEach(image=>{const current=merged.get(image.src);merged.set(image.src,current?{...current,caption:current.caption||image.caption,category:current.category||image.category,personIds:[...new Set([...imagePersonIds(current),...imagePersonIds(image)])]}:image);});
  return [...merged.values()];
}
function gallerySection(record, includeProfile=false, personId=""){
  const items=personId?personGalleryImages(personId):galleryImages(record,includeProfile);
  if(!items.length) return '<p class="detail-empty">Inga bilder är inlagda ännu.</p>';
  return `<p class="detail-media-summary">${items.length} ${items.length===1?'bild':'bilder'} i galleriet</p><div class="detail-media-grid">${items.map((item,index)=>`<figure class="detail-media"><button class="detail-media-button" type="button" data-gallery-item data-gallery-index="${index}" data-gallery-src="${escapeHtml(item.src)}" data-gallery-caption="${escapeHtml(item.caption||'Bild ur familjearkivet')}" aria-label="Öppna bild ${index+1} av ${items.length}"><img src="${escapeHtml(item.src)}" alt="${escapeHtml(item.caption||record.name||'Arkivbild')}" loading="lazy"><figcaption>${escapeHtml(item.caption||'Bild ur familjearkivet')}<br><span class="gallery-category">${escapeHtml(IMAGE_CATEGORY_LABELS[item.category]||'Bild')}</span></figcaption></button></figure>`).join('')}</div>`;
}
function researchStatus(status){return {confirmed:"Bekräftat",strong:"Starkt stöd",hypothesis:"Hypotes",excluded:"Avförd"}[status]||"Öppet spår";}
function portraitHTML(person,className="detail-photo"){
  const crop=person?.photoCrop||{};
  const clamp=(value,min,max,fallback)=>{const number=Number(value);return Number.isFinite(number)?Math.min(max,Math.max(min,number)):fallback;};
  const x=clamp(crop.x,0,100,50),y=clamp(crop.y,0,100,50),zoom=clamp(crop.zoom,1,3,1);
  const photo=person?.photo||person?.image||"/assets/person-placeholder.svg";
  return `<span class="portrait-frame ${className}" style="--photo-x:${x}%;--photo-y:${y}%;--photo-zoom:${zoom};"><img class="portrait-image" src="${escapeHtml(photo)}" alt="Porträtt av ${escapeHtml(person?.name||"personen")}" loading="eager"></span>`;
}
function branchPerson(branch,id){return id===branch.rootPersonId?PEOPLE[id]:branch.people?.[id];}
function branchPersonLink(branch,id,className="emigrant-family-person"){
  const person=branchPerson(branch,id);if(!person)return "";
  const url=id===branch.rootPersonId?personUrl(id):emigrantPersonUrl(branch.id,id);
  return `<a class="${className}" href="${url}"><strong>${escapeHtml(person.name)}</strong><span>${escapeHtml([person.relation,person.born,person.died,person.location].filter(Boolean).join(" · "))}</span></a>`;
}
function emigrantFamilyTree(branch,family,seen=new Set(),depth=0){
  if(!family||seen.has(family.id))return "";const next=new Set(seen);next.add(family.id);
  const partners=family.partners.map(id=>branchPersonLink(branch,id)).join('<span class="emigrant-family-and">och</span>');
  const children=family.children.map(id=>{const childFamily=branch.families.find(row=>row.partners.includes(id)&&row.children.length);return `<li>${branchPersonLink(branch,id,"emigrant-family-person child")}${childFamily?`<details class="emigrant-family-more"><summary>Visa nästa generation</summary>${emigrantFamilyTree(branch,childFamily,next,depth+1)}</details>`:""}</li>`}).join("");
  return `<div class="emigrant-family-branch"><div class="emigrant-family-couple">${partners}</div>${children?`<ol class="emigrant-family-children">${children}</ol>`:'<p class="detail-empty">Inga säkert kopplade barn är införda.</p>'}<p class="emigrant-family-source"><span class="research-status ${escapeHtml(family.status)}">${researchStatus(family.status)}</span>${escapeHtml(family.source||"")}</p></div>`;
}
function emigrantTree(branch){
  const rootFamily=branch.families.find(family=>family.partners.includes(branch.rootPersonId));
  return rootFamily?`<div class="emigrant-tree-shell">${emigrantFamilyTree(branch,rootFamily)}<p class="emigrant-tree-note">Endast relationer med stöd i Master 4 visas i trädet.</p></div>`:'<p class="detail-empty">Inga säkert belagda relationer är införda.</p>';
}
function personArticle(id){
  const person = PEOPLE[id];
  const facts = [...(personAliases(person).length ? [["Sekundära namn",personAliases(person).join(", ")]] : []),...(person.place ? [["Gård/plats",person.place]] : []),...(person.facts || [])];
  const story = person.story?.length ? person.story : ["Ännu inte utforskad."];
  const relations = [...(person.parents || []),PARTNER[id],...(person.children || [])].filter(Boolean);
  const emigrantLink = EMIGRANT_BRANCHES[id] ? `<section class="detail-section"><h2>Emigrantgren</h2><div class="detail-link-grid"><a class="detail-link-card" href="${emigrantUrl(id)}"><span class="detail-link-title">Öppna sekundärt släktträd</span><span class="detail-link-meta">${escapeHtml(EMIGRANT_BRANCHES[id].destinationCountry || "Emigrantarkivet")}</span></a></div></section>` : "";
  return `<div class="detail-hero"><div><nav class="breadcrumbs" aria-label="Brödsmulor"><a href="/">Startsida</a><span>/</span><a href="/personarkiv/">Personarkiv</a><span>/</span><strong>${escapeHtml(person.name)}</strong></nav><p class="detail-kicker">Personsida</p><h1 class="detail-title">${escapeHtml(person.name)}</h1>${personAliases(person).length?`<p class="detail-name-aliases"><span>Även känd som</span> ${escapeHtml(personAliases(person).join(" · "))}</p>`:""}<p class="detail-subtitle">${escapeHtml([person.role,person.born ? `född ${person.born}`:"",person.died ? `avliden ${person.died}`:""].filter(Boolean).join(" · "))}</p><p class="detail-summary">${linkEntities(story[0])}</p></div><div class="detail-hero-side">${portraitHTML(person)}<div class="detail-actions"><a class="btn" href="${storyUrl(id)}">Berättelseläge</a></div></div></div><div class="detail-layout"><main class="detail-main"><section class="detail-section"><h2>Livshistoria</h2><div class="detail-story">${story.map(text=>`<p>${linkEntities(text)}</p>`).join("")}</div></section><section class="detail-section"><h2>Livslinje</h2>${timelineList(person.timeline || [])}</section>${chicagoResidenceHTML(id, 2)}${["karl_oskar_bengtsson","anders_g_bengtsson","nils_johan_bengtsson_1869","bengt_a_nilsson","sara_britta_andersdotter","marten_andersson_1701","anders_persson_valagarden","borge_nilsson_valagarden","karin_borgesdotter_valagarden","gunnil_borgesdotter_valagarden","helena_jonsdotter_1713","anna_martensdotter_jon_nilsgard","olof_andersson_jon_nilsgard","kerstin_martensdotter"].includes(id)?`<section class="detail-section"><h2>Källor</h2>${evidenceList(recordSources(person))}</section>${person.uncertainties?.length?`<section class="detail-section"><h2>Osäkerheter</h2>${evidenceList(person.uncertainties,true)}</section>`:""}`:""}<section class="detail-section"><h2>Bilder</h2>${gallerySection(person,true,id)}</section></main><aside class="detail-side"><section class="detail-section"><h2>Fakta</h2>${factsList(facts)}</section><section class="detail-section"><h2>Familjerelationer</h2>${listLinks(relations,"Inga relationer inlagda ännu.")}</section>${emigrantLink}</aside></div>`;
}
function placeMatchesPerson(place, person){
  const haystack = [person.place,...(person.facts || []).flat(),...(person.story || []),...(person.timeline || []).flat()].filter(Boolean).join(" ").toLocaleLowerCase("sv");
  return [place.name,...placeAliases(place),...(place.formerNames||[])].some(alias=>haystack.includes(String(alias).toLocaleLowerCase("sv")));
}
// Historical map evidence is separate from the shared place and its modern map marker.
function historicalPlaceLocationHTML(placeId, headingLevel){
  if(placeId !== "wahlagarden") return "";
  const heading = headingLevel === 2 ? "h2" : "h3";
  return `<section class="detail-section" id="gardslaget-1706" aria-labelledby="gardslaget-1706-heading">
    <${heading} id="gardslaget-1706-heading">Gårdsläget 1706</${heading}>
    <div class="detail-story">
      <p>På 1706 års karta (Lantmäteriets akt M70-15:1) är Träslöv nr 5 markerad som ”Joen Nilssons” gård. Pär Connelids utredning för Varbergs kommun placerar gårdstomten i östra delen av dagens Sannes, ungefär 100 meter söder om Trädlyckevägen.</p>
      <figure style="margin:1rem 0">
        <a href="/assets/maps/traslov-valagarden-1706.webp" aria-label="Öppna kartutsnittet i full storlek"><img src="/assets/maps/traslov-valagarden-1706.webp" alt="Handritad karta över Träslövs by från 1706 med hus, åkrar och ängar vid gård nr 5" width="620" height="477" loading="lazy" decoding="async" style="display:block;max-width:100%;height:auto;border-radius:8px"></a>
        <figcaption style="margin-top:.5rem">Träslövs by 1706, utsnitt. Lantmäteristyrelsens arkiv, akt M70-15:1. Hämtat ur <a href="https://varberg.se/download/18.4a8d364219b24c132212f496/1765880472361/Bilaga%203.%20Landskapshistorisk%20utredning%20inom%20blivande%20naturreservatet%20Nedreg%C3%A5rden%20Varbergs%20kommun%2C%20Hallands%20l%C3%A4n_mask.pdf#page=7">figur 2 i Varbergs kommuns utredning</a>.</figcaption>
      </figure>
      <p>Uppgiften gäller gårdstomtens ungefärliga läge 1706. Den fastställer varken dagens fastighetsgränser eller när släkten bodde där.</p>
      <p><a href="https://varberg.se/download/18.4a8d364219b24c132212f496/1765880472361/Bilaga%203.%20Landskapshistorisk%20utredning%20inom%20blivande%20naturreservatet%20Nedreg%C3%A5rden%20Varbergs%20kommun%2C%20Hallands%20l%C3%A4n_mask.pdf#page=6">Läs kommunens utredning, avsnitt 2.2 och figur 2</a> · <a href="https://www.slaktingar.se/forsamling/traslovs-socken">Se Valagården i gårdsregistret (Träslöv nr 5)</a></p>
    </div>
  </section>`;
}

function valagardenPhotoResearchHTML(place){
  if(place.id!=="wahlagarden" || !place.historicalPhotoResearch?.length) return "";
  const links=items=>`<ul class="evidence-list">${items.map(item=>`<li class="evidence-item uncertain"><a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.label)}</a><br>${escapeHtml(item.description)}</li>`).join("")}</ul>`;
  return `<div class="detail-story" id="historiska-flygfoton"><h3>Historiska flygfoton</h3><p>De två daterade bilderna från 1963 och 1976 visas i galleriet. Datakälla <a href="https://www.lantmateriet.se/sv/kartor/vara-karttjanster/min-karta/">Lantmäteriets Min karta</a>. ©Lantmäteriet. Beskurna skärmklipp enligt <a href="https://creativecommons.org/licenses/by/4.0/deed.sv">CC BY 4.0</a>. Fotograferingsåren har kontrollerats i <a href="https://karta.varberg.se/historiska-fonstret/">Varbergs historiska fönster</a>.</p><h4>Sannolika fotografier från 1950-talet – externa original</h4><p>Fotografierna är länkade till Flygfotohistorias arkiv eftersom rättigheterna är förbehållna. Identifieringarna är ännu inte slutligt bekräftade.</p>${links(place.historicalPhotoResearch)}<h4>Äldre flygnegativ – ännu inte identifierade</h4><p>Arkivspår i Lantmäteriets GeoLex. De är inte bekräftade fotografier av själva Valagården.</p>${links(place.olderAerialNegatives||[])}</div>`;
}

function placeArticle(place){
  const people = Array.isArray(place.relatedPersonIds) ? place.relatedPersonIds.filter(id=>PEOPLE[id]) : Object.entries(PEOPLE).filter(([,person])=>placeMatchesPerson(place,person)).map(([id])=>id);
  const story = place.story?.length ? place.story : [place.note || "Ingen längre platsbeskrivning är inlagd ännu."];
  const facts = [["Område",place.area || "Ej angivet"],...(placeAliases(place).length ? [["Sekundära namn",placeAliases(place).join(", ")]] : []),...(place.facts || [])];
  const cover=place.coverImage||"";
  return `<div class="detail-hero${cover?" has-cover":""}">${cover?`<img class="detail-cover-image" src="${escapeHtml(cover)}" alt="" aria-hidden="true">`:""}<div><nav class="breadcrumbs" aria-label="Brödsmulor"><a href="/">Startsida</a><span>/</span><a href="/gardar/">Gårdsarkiv</a><span>/</span><strong>${escapeHtml(place.name)}</strong></nav><p class="detail-kicker">Gårdssida</p><h1 class="detail-title">${escapeHtml(place.name)}</h1>${placeAliases(place).length?`<p class="detail-name-aliases"><span>Även känd som</span> ${escapeHtml(placeAliases(place).join(" · "))}</p>`:""}<p class="detail-subtitle">${escapeHtml(place.area || "")}</p><p class="detail-summary">${linkEntities(story[0])}</p></div></div><div class="detail-layout"><main class="detail-main">${historicalPlaceLocationHTML(place.id, 2)}<section class="detail-section"><h2>Platsens historia</h2><div class="detail-story">${story.map(text=>`<p>${linkEntities(text)}</p>`).join("")}</div></section><section class="detail-section"><h2>Tidslinje</h2>${timelineList(place.timeline || [])}</section>${place.residenceTimeline?.length?`<section class="detail-section" id="boendehistorik"><h2>Släktens boende på Valagården</h2><p class="detail-story">Axels släktled på Valagården, från Mårten till idag. Tidslinjen skiljer mellan belagt boende, familjeuppgifter och brukande. Andra gårdshushåll ingår inte.</p>${timelineList(place.residenceTimeline)}${place.possibleFamilyResidenceTimeline?.length?`<h3>Möjligt äldre släktled (ännu inte bevisat)</h3>${timelineList(place.possibleFamilyResidenceTimeline)}${listLinks(place.familyResearchPersonIds || [],"Inga personkort ännu.")}`:""}</section>`:""}<section class="detail-section"${place.id==="wahlagarden"?' id="bilder"':""}><h2>Bilder</h2>${place.id==="wahlagarden"?'<p class="detail-story">Kartorna visar Valagårdens äldre gårdsmiljö och Träslövs omgivningar. Jämför <a href="https://historiskakartor.lantmateriet.se/hk/viewer/share/M70-15:3/4c4d535f4d37302d31353a33/lms2/LMS/Tr%C3%A4sl%C3%B6vs%20socken%20Tr%C3%A4sl%C3%B6v%20nr%201-19/Storskifte">storskiftesakten M70-15:3 (1808)</a> och <a href="https://varberg.se/download/18.4a8d364219b24c132212f496/1765880472361/Bilaga%203.%20Landskapshistorisk%20utredning%20inom%20blivande%20naturreservatet%20Nedreg%C3%A5rden%20Varbergs%20kommun%2C%20Hallands%20l%C3%A4n_mask.pdf#page=9">Varbergs kommuns landskapshistoriska utredning</a>. Nedregården är en separat gårdsmiljö, inte Valagården.</p>':""}${gallerySection(place)}${valagardenPhotoResearchHTML(place)}</section>${["wahlagarden","nygard_traslov","klockaregarden"].includes(place.id)?`<section class="detail-section"><h2>Källor</h2>${evidenceList(recordSources(place))}</section><section class="detail-section"><h2>Osäkerheter</h2>${evidenceList(place.uncertainties,true)}</section>`:""}</main><aside class="detail-side"><section class="detail-section"><h2>Fakta</h2>${factsList(facts)}</section><section class="detail-section"><h2>Kopplade personer</h2>${listLinks(people,"Inga personer är kopplade hit ännu.")}</section></aside></div>`;
}
function emigrantArticleBase(id){
  const branch = EMIGRANT_BRANCHES[id];
  const person = PEOPLE[branch.rootPersonId];
  const status = branch.emigrationConfirmed ? "Bekräftad emigration" : branch.status === "working" ? "Under utredning" : "Öppet emigrantspår";
  const descendants = Object.keys(branch.people || {});
  const sourceGroups=(branch.sourceGroups||[]).map(group=>`<section class="source-group"><h3>${escapeHtml(group.title)}</h3>${evidenceList(group.items)}</section>`).join("");
  const research=(items,kind)=>(items||[]).map(item=>`<article class="research-item ${escapeHtml(item.status||kind)}"><span class="research-status ${escapeHtml(item.status||kind)}">${researchStatus(item.status||kind)}</span><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.text||item.reason||"")}</p></article>`).join("")||'<p class="detail-empty">Inga poster.</p>';
  return `<div class="detail-hero"><div><nav class="breadcrumbs" aria-label="Brödsmulor"><a href="/">Startsida</a><span>/</span><a href="/emigranter/">Emigrantarkiv</a><span>/</span><strong>${escapeHtml(person.name)}</strong></nav><p class="detail-kicker">Sekundärt släktträd · ${escapeHtml(branch.branchLabel || "Släktgren")}</p><h1 class="detail-title">${escapeHtml(person.name)}</h1><div class="emigrant-route"><strong>${escapeHtml(branch.originCountry || "Sverige")}</strong><span class="emigrant-route-arrow" aria-hidden="true">→</span><strong>${escapeHtml(branch.destinationCountry || "Okänd destination")}</strong></div><p class="detail-subtitle">${escapeHtml(status)}</p><p class="detail-summary">${linkEntities(branch.summary)}</p></div><div class="detail-actions"><a class="btn" href="${personUrl(branch.rootPersonId)}">Öppna personsida</a></div></div><div class="detail-layout"><main class="detail-main"><section class="detail-section"><h2>Emigrantspåret</h2><div class="detail-story">${(branch.story || []).map(text=>`<p>${linkEntities(text)}</p>`).join("")}</div></section><section class="detail-section"><h2>Sekundärt släktträd</h2>${emigrantTree(branch)}</section><section class="detail-section"><h2>Tidslinje</h2>${timelineList(branch.timeline || [])}</section><section class="detail-section"><h2>Platser och adresser</h2>${factsList((branch.places||[]).map(place=>[`${place.name}${place.period?` (${place.period})`:""}`,place.note||""]))}</section><section class="detail-section"><h2>Källor</h2><div class="source-groups">${sourceGroups}</div></section><section class="detail-section"><h2>Hypoteser</h2><div class="research-list">${research(branch.hypotheses,"hypothesis")}</div></section><section class="detail-section"><h2>Avförda kandidater</h2><div class="research-list">${research(branch.excludedCandidates,"excluded")}</div></section><section class="detail-section"><h2>Osäkerheter och öppna spår</h2>${evidenceList(branch.uncertainties,true)}</section></main><aside class="detail-side"><section class="detail-section"><h2>Grenfakta</h2>${factsList(branch.facts || [])}</section><section class="detail-section"><h2>Personregister för grenen</h2><div class="emigrant-descendant-list">${descendants.map(personId=>branchPersonLink(branch,personId,"emigrant-descendant")).join("")}</div></section></aside></div>`;
}
function emigrantArticle(id){
  const branch=EMIGRANT_BRANCHES[id];
  const unplaced=(branch.unplacedDescendants||[]).map(item=>{
    const record=item.personId?branch.people[item.personId]:null;
    return `<article class="research-item ${escapeHtml(item.status||"open")}"><span class="research-status ${escapeHtml(item.status||"open")}">${researchStatus(item.status)}</span><h3>${record?branchPersonLink(branch,item.personId,"inline-emigrant-person"):escapeHtml(item.names||"Namngivna efterkommande")}</h3><p>${escapeHtml([item.relation,item.note].filter(Boolean).join(". "))}</p></article>`;
  }).join("")||'<p class="detail-empty">Inga ofördelade efterkommande.</p>';
  const priorities=(branch.researchPriorities||[]).map(item=>`<article class="research-item ${escapeHtml(item.status||"open")}"><span class="research-status ${escapeHtml(item.status||"open")}">${researchStatus(item.status)}</span><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.text||"")}</p></article>`).join("")||'<p class="detail-empty">Inga prioriterade forskningsuppgifter.</p>';
  const addition=`<section class="detail-section"><h2>Efterkommande utan säker föräldraplacering</h2><div class="research-list">${unplaced}</div></section><section class="detail-section"><h2>Prioriterade forskningsuppgifter</h2><div class="research-list">${priorities}</div></section>`;
  return emigrantArticleBase(id).replace('</main><aside class="detail-side">',`${addition}</main><aside class="detail-side">`);
}
function emigrantPersonArticle(branchId,personId){
  const branch=EMIGRANT_BRANCHES[branchId],person=branch.people[personId],root=PEOPLE[branch.rootPersonId];
  const parents=[],partners=[],children=[];
  branch.families.forEach(family=>{if(family.children.includes(personId))parents.push(...family.partners);if(family.partners.includes(personId)){partners.push(...family.partners.filter(id=>id!==personId));children.push(...family.children)}});
  const links=(ids,empty)=>{const unique=[...new Set(ids)];return unique.length?`<div class="emigrant-descendant-list">${unique.map(id=>branchPersonLink(branch,id,"emigrant-descendant")).join("")}</div>`:`<p class="detail-empty">${escapeHtml(empty)}</p>`};
  const facts=[...(person.aliases?.length?[["Sekundära namn",person.aliases.join(", ")]]:[]),...(person.location?[["Plats",person.location]]:[]),...(person.facts||[])];
  const description=person.summary||`${person.name}, person i ${root.name}s amerikanska emigrantgren.`;
  return `<div class="detail-hero"><div><nav class="breadcrumbs" aria-label="Brödsmulor"><a href="/">Startsida</a><span>/</span><a href="/emigranter/">Emigrantarkiv</a><span>/</span><a href="${emigrantUrl(branchId)}">${escapeHtml(root.name)}s gren</a><span>/</span><strong>${escapeHtml(person.name)}</strong></nav><p class="detail-kicker">Person i amerikansk emigrantgren</p><h1 class="detail-title">${escapeHtml(person.name)}</h1><p class="detail-subtitle">${escapeHtml([person.relation,person.born?`född ${person.born}`:"",person.died?`avliden ${person.died}`:"",person.location].filter(Boolean).join(" · "))}</p><span class="research-status ${escapeHtml(person.status||"open")}">${researchStatus(person.status)}</span><p class="detail-summary">${escapeHtml(description)}</p></div><div class="detail-hero-side">${portraitHTML(person)}<div class="detail-actions"><a class="btn" href="${emigrantUrl(branchId)}">Visa hela emigrantgrenen</a></div></div></div><div class="detail-layout"><main class="detail-main"><section class="detail-section"><h2>Livshistoria</h2><div class="detail-story">${(person.story?.length?person.story:[description]).map(text=>`<p>${escapeHtml(text)}</p>`).join("")}</div></section><section class="detail-section"><h2>Livslinje</h2>${timelineList(emigrantPhotoTimeline(person,personId))}</section>${emigrantPhotoEvidenceHTML(personId,2)}${emigrantBensonFamilyPhotoHTML(personId,2)}${(!emigrantPhotoEvidence(personId) && !BENSON_FAMILY_PHOTO_IDS.has(personId)) || person.photo || person.images?.length ? `<section class="detail-section"><h2>Bilder och dokument</h2>${gallerySection(person,true)}</section>` : ""}<section class="detail-section"><h2>Källor</h2>${evidenceList(person.sources||[])}${emigrantSourceLinksHTML(person.sourceLinks)}</section><section class="detail-section"><h2>Osäkerheter</h2>${evidenceList(person.uncertainties||[],true)}</section></main><aside class="detail-side">${person.isLiving?'<section class="detail-section privacy-note"><h2>Integritet</h2><p>Personen kan vara i livet. Privata kontaktuppgifter och exakta privata adresser visas därför inte.</p></section>':""}<section class="detail-section"><h2>Fakta</h2>${factsList(facts)}</section><section class="detail-section"><h2>Föräldrar</h2>${links(parents,"Inga säkert kopplade föräldrar är inlagda.")}</section><section class="detail-section"><h2>Make eller maka</h2>${links(partners,"Ingen make eller maka är säkert inlagd.")}</section><section class="detail-section"><h2>Barn</h2>${links(children,"Inga säkert kopplade barn är inlagda.")}</section></aside></div>`;
}
function detailPage(article, head){
  let html = setHead(template, head).replace('<body class="page-home">','<body class="page-detail">');
  return html.replace('<section class="detail-page" id="detailPage" data-page="detail" aria-live="polite"></section>', `<section class="detail-page open" id="detailPage" data-page="detail" aria-live="polite">${article}</section>`);
}
function archivePage(kind){
  const isPeople = kind === "personarkiv";
  const title = isPeople ? "Personarkiv - Nilsson/Bengtsson släktträd" : "Gårdsarkiv - Nilsson/Bengtsson släktträd";
  const description = isPeople ? "Alla personer i Nilsson/Bengtsson-släkten, sorterade efter släktled, gårdar och platser." : "Alla gårdar, orter och platser som förekommer i Nilsson/Bengtsson-släktens familjearkiv.";
  let html = setHead(template,{title,description,path:isPeople?"/personarkiv/":"/gardar/",jsonLd:{"@context":"https://schema.org","@type":"CollectionPage","name":title,"description":description}})
    .replace('<body class="page-home">', `<body class="page-${isPeople ? "personarkiv" : "gardarkiv"}">`);
  if(isPeople){
    const links = Object.keys(PEOPLE).sort((a,b)=>PEOPLE[a].name.localeCompare(PEOPLE[b].name,"sv")).map(id=>`<a class="archive-item" href="${personUrl(id)}"><span class="archive-item-name">${escapeHtml(PEOPLE[id].name)}${personAliases(PEOPLE[id]).length?` / ${escapeHtml(personAliases(PEOPLE[id]).join(" / "))}`:""}</span><span class="archive-item-meta">${escapeHtml([PEOPLE[id].born,PEOPLE[id].place].filter(Boolean).join(" · "))}</span></a>`).join("");
    html = html.replace('<div id="personArchive" class="archive-grid"></div>', `<div id="personArchive" class="archive-grid"><article class="archive-group"><h3>Alla personer</h3><div class="archive-list">${links}</div></article></div>`);
  }else{
    const links = PLACES.slice().sort((a,b)=>a.name.localeCompare(b.name,"sv")).map(place=>`<article class="archive-group"><h3>${escapeHtml(place.name)}</h3><p class="archive-group-meta">${escapeHtml(place.area || "Område saknas")}</p><a class="archive-item" href="${placeUrl(place)}"><span class="archive-item-name">Öppna gårdssida</span></a></article>`).join("");
    html = html.replace('<div id="placeArchive" class="archive-grid"></div>', `<div id="placeArchive" class="archive-grid">${links}</div>`);
  }
  return html;
}
function emigrantArchivePage(){
  const title = "Emigrantarkiv - Nilsson/Bengtsson släktträd";
  const description = "Emigranter och separata internationella släktgrenar i Nilsson/Bengtsson-släkten.";
  let html = setHead(template,{title,description,path:"/emigranter/",jsonLd:{"@context":"https://schema.org","@type":"CollectionPage","name":title,"description":description}})
    .replace('<body class="page-home">','<body class="page-emigrantarkiv">');
  const links = Object.values(EMIGRANT_BRANCHES).filter(branch=>PEOPLE[branch.rootPersonId]).sort((a,b)=>PEOPLE[a.rootPersonId].name.localeCompare(PEOPLE[b.rootPersonId].name,"sv")).map(branch=>{
    const person = PEOPLE[branch.rootPersonId];
    return `<article class="archive-group"><p class="archive-section-label">${escapeHtml(branch.branchLabel || "Emigrantgren")}</p><h3>${escapeHtml(person.name)}</h3><div class="emigrant-route"><strong>${escapeHtml(branch.originCountry || "Sverige")}</strong><span class="emigrant-route-arrow" aria-hidden="true">→</span><strong>${escapeHtml(branch.destinationCountry || "Okänd destination")}</strong></div><p class="archive-group-meta">${escapeHtml([person.born ? `född ${person.born}` : "",branch.emigrationConfirmed ? "Bekräftad emigration" : "Under utredning"].filter(Boolean).join(" · "))}</p><p class="place-note">${escapeHtml(branch.summary)}</p><div class="archive-list" style="margin-top:12px"><a class="archive-item" href="${emigrantUrl(branch.id)}"><span class="archive-item-name">Öppna emigrantgren</span><span class="archive-item-meta">${escapeHtml((branch.destinationAreas || []).join(" · ") || "Destination utreds")}</span></a></div></article>`;
  }).join("");
  return html.replace('<div id="emigrantArchive" class="archive-grid"></div>', `<div id="emigrantArchive" class="archive-grid">${links}</div>`);
}
function galleryArchiveItems(){
  const items=[];
  Object.entries(PEOPLE).forEach(([ownerId,person])=>galleryImages(person,true).forEach((image,index)=>items.push({...image,id:`person:${ownerId}:image:${index}`,ownerType:"person",ownerId,ownerName:person.name,ownerUrl:personUrl(ownerId)})));
  PLACES.forEach(place=>galleryImages(place).forEach((image,index)=>items.push({...image,id:`place:${place.id}:image:${index}`,ownerType:"place",ownerId:place.id,ownerName:place.name,ownerUrl:placeUrl(place)})));
  return items.sort((a,b)=>a.ownerName.localeCompare(b.ownerName,"sv")||(a.caption||"").localeCompare(b.caption||"","sv"));
}
const DISCOVERY_KIND_LABELS={person:"Person",place:"Gård eller plats",media:"Bild ur arkivet",emigrant:"Emigrantspår"};
function discoveryInitials(value){return String(value||"N B").split(/\s+/).filter(Boolean).slice(0,2).map(part=>part[0]).join("").toLocaleUpperCase("sv");}
function staticDiscoveryItems(){
  const rows=[];
  Object.entries(PEOPLE).forEach(([id,person])=>{const images=galleryImages(person,true),summary=(person.story||[]).find(Boolean)||person.role||"Öppna personsidan för att läsa mer.";rows.push({key:`person:${id}`,kind:"person",title:person.name,summary,meta:[person.born?`född ${person.born}`:"",person.died?`död ${person.died}`:"",person.place].filter(Boolean).join(" · "),image:images[0]?.src||"",href:personUrl(id),score:(person.story?.length||0)*3+(person.timeline?.length||0)*2+recordSources(person).length+images.length*3});});
  PLACES.forEach(place=>{const images=galleryImages(place),summary=(place.story||[]).find(Boolean)||place.note||"Öppna platsens arkivsida för att läsa mer.";rows.push({key:`place:${place.id}`,kind:"place",title:place.name,summary,meta:[place.area,place.aliases?.length?`${place.aliases.length} alternativa namn`:""].filter(Boolean).join(" · "),image:place.coverImage||images[0]?.src||"",href:placeUrl(place),score:(place.story?.length||0)*3+(place.timeline?.length||0)*2+recordSources(place).length+images.length*3});});
  galleryArchiveItems().forEach(item=>rows.push({key:`media:${item.id}`,kind:"media",title:item.caption||`Bild kopplad till ${item.ownerName}`,summary:`Publicerad i arkivet för ${item.ownerName}.`,meta:[IMAGE_CATEGORY_LABELS[item.category]||"Bild",item.ownerName].join(" · "),image:item.src,href:item.ownerUrl,score:8}));
  Object.entries(EMIGRANT_BRANCHES).forEach(([id,branch])=>{const root=PEOPLE[branch.rootPersonId];if(!root)return;rows.push({key:`emigrant:${id}`,kind:"emigrant",title:`${root.name}s emigrantgren`,summary:branch.summary||"Följ emigrantspåret och de dokumenterade efterkommande.",meta:[branch.originCountry,branch.destinationCountry,Object.keys(branch.people||{}).length?`${Object.keys(branch.people||{}).length} personer`:""].filter(Boolean).join(" → "),image:galleryImages(root,true)[0]?.src||"",href:emigrantUrl(id),score:20+(branch.story?.length||0)*2+Object.keys(branch.people||{}).length});});
  const buckets=Object.fromEntries(Object.keys(DISCOVERY_KIND_LABELS).map(kind=>[kind,rows.filter(row=>row.kind===kind).sort((a,b)=>b.score-a.score||a.title.localeCompare(b.title,"sv"))]));
  const order=["person","place","person","media","emigrant","place","person","media","person"],selected=[];
  order.forEach(kind=>{const next=buckets[kind]?.shift();if(next)selected.push(next);});
  rows.filter(row=>!selected.some(item=>item.key===row.key)).sort((a,b)=>b.score-a.score).some(row=>{selected.push(row);return selected.length>=9;});
  return selected.slice(0,9);
}
function staticDiscoveryMedia(item){return item.image?`<img src="${escapeHtml(item.image)}" alt="" loading="lazy">`:`<div class="discover-media-fallback">${escapeHtml(discoveryInitials(item.title))}</div>`;}
function galleryArchivePage(){
  const title="Galleriarkiv - Nilsson/Bengtsson släktträd";
  const description="Fotografier, dokument och föremål som hör till personer och gårdar i Nilsson/Bengtsson-släktens familjearkiv.";
  let html=setHead(template,{title,description,path:"/galleri/",jsonLd:{"@context":"https://schema.org","@type":"CollectionPage","name":"Galleriarkiv","description":description,"url":`${SITE_URL}/galleri/`}})
    .replace('<body class="page-home">','<body class="page-galleriarkiv">');
  const items=galleryArchiveItems();
  const cards=items.map((item,index)=>`<article class="gallery-archive-card category-${escapeHtml(item.category||"place")}"><button class="gallery-archive-button" type="button" data-gallery-item data-gallery-index="${index}" data-gallery-src="${escapeHtml(item.src)}" data-gallery-caption="${escapeHtml(item.caption||`Bild kopplad till ${item.ownerName}`)}" aria-label="Öppna ${escapeHtml(item.caption||`bild kopplad till ${item.ownerName}`)}"><img class="gallery-archive-image" src="${escapeHtml(item.src)}" alt="${escapeHtml(item.caption||`Bild kopplad till ${item.ownerName}`)}" loading="lazy"></button><div class="gallery-archive-body"><p class="gallery-archive-caption">${escapeHtml(item.caption||"Bild ur familjearkivet")}</p><div class="gallery-archive-meta"><span class="gallery-category">${escapeHtml(IMAGE_CATEGORY_LABELS[item.category]||"Bild")}</span><div class="gallery-owner-links">${[...(item.ownerType==="person"?[item.ownerId]:[]),...imagePersonIds(item)].filter((id,pos,ids)=>PEOPLE[id]&&ids.indexOf(id)===pos).map(id=>`<a class="gallery-owner-link" href="${personUrl(id)}">${escapeHtml(PEOPLE[id].name)}</a>`).join("")}${item.ownerType==="place"?`<a class="gallery-owner-link place" href="${item.ownerUrl}">${escapeHtml(item.ownerName)}</a>`:""}</div></div></div></article>`).join("")||'<p class="detail-empty">Inget bildmaterial är publicerat ännu.</p>';
  return html.replace('<span class="archive-count" id="galleryArchiveCount"></span>',`<span class="archive-count" id="galleryArchiveCount">${items.length} ${items.length===1?"post":"poster"} i arkivet</span>`).replace('<div id="galleryArchive" class="gallery-archive-grid"></div>',`<div id="galleryArchive" class="gallery-archive-grid">${cards}</div>`);
}
function discoveryPage(){
  const title="Upptäck familjearkivet - Nilsson/Bengtsson släktträd";
  const description="Upptäck personer, gårdar, bilder och emigrantspår ur Nilsson/Bengtsson-släktens dokumenterade familjearkiv.";
  let html=setHead(template,{title,description,path:"/upptack/",jsonLd:{"@context":"https://schema.org","@type":"CollectionPage","name":"Upptäck familjearkivet",description,"url":`${SITE_URL}/upptack/`}}).replace('<body class="page-home">','<body class="page-upptack">');
  const rows=staticDiscoveryItems(),main=rows[0],stats=[[Object.keys(PEOPLE).length,"personer"],[PLACES.length,"platser"],[galleryArchiveItems().length,"bilder"],[sourceArchiveItems().length,"källor"]];
  const feature=main?`<article class="discover-feature"><div class="discover-feature-media">${staticDiscoveryMedia(main)}</div><div class="discover-feature-copy"><span class="discover-kind">Dagens upptäckt · ${escapeHtml(DISCOVERY_KIND_LABELS[main.kind])}</span><h2 class="discover-feature-title">${escapeHtml(main.title)}</h2><p class="discover-meta">${escapeHtml(main.meta)}</p><p class="discover-summary">${escapeHtml(main.summary)}</p><a class="btn" href="${escapeHtml(main.href)}">Öppna i arkivet</a></div></article>`:'<p class="discover-empty">Det finns ännu inget publicerat material.</p>';
  const cards=rows.slice(1).map(item=>`<a class="discover-card" href="${escapeHtml(item.href)}"><div class="discover-card-media">${staticDiscoveryMedia(item)}</div><div class="discover-card-body"><span class="discover-kind">${escapeHtml(DISCOVERY_KIND_LABELS[item.kind])}</span><h2 class="discover-card-title">${escapeHtml(item.title)}</h2><p class="discover-summary">${escapeHtml(item.summary)}</p><p class="discover-meta">${escapeHtml(item.meta)}</p></div></a>`).join("");
  return html.replace('<div class="discover-stats" id="discoverStats" aria-label="Arkivets omfattning"></div>',`<div class="discover-stats" id="discoverStats" aria-label="Arkivets omfattning">${stats.map(([value,label])=>`<span class="discover-stat"><strong>${value}</strong>${label}</span>`).join("")}</div>`).replace('<div id="discoverFeature" aria-live="polite"></div>',`<div id="discoverFeature" aria-live="polite">${feature}</div>`).replace('<div class="discover-grid" id="discoverGrid"></div>',`<div class="discover-grid" id="discoverGrid">${cards}</div>`);
}
function sourceArchivePage(){
  const title="Källarkiv - Nilsson/Bengtsson släktträd";
  const description="Sökbara källhänvisningar till personer, gårdar, platser och emigrantgrenar i Nilsson/Bengtsson-släktens familjearkiv.";
  let html=setHead(template,{title,description,path:"/kallor/",jsonLd:{"@context":"https://schema.org","@type":"CollectionPage","name":"Källarkiv",description,"url":`${SITE_URL}/kallor/`}})
    .replace('<body class="page-home">','<body class="page-kallarkiv">');
  const items=sourceArchiveItems();
  const cards=items.map(row=>`<article class="source-card"><div class="source-card-head"><span class="source-type ${escapeHtml(row.type)}">${escapeHtml(SOURCE_TYPE_LABELS[row.type])}</span><span class="source-owner-count">${row.owners.length} ${row.owners.length===1?"koppling":"kopplingar"}</span></div><p class="source-citation">${sourceCitationHTML(row.citation)}</p>${row.contexts.length?`<p class="source-context">Källgrupp: ${escapeHtml(row.contexts.join(" · "))}</p>`:""}<div class="source-owner-list" aria-label="Källan används för">${row.owners.map(owner=>`<a class="source-owner-link ${escapeHtml(owner.kind)}${owner.subtype?` ${escapeHtml(owner.subtype)}`:""}" href="${escapeHtml(owner.url)}">${escapeHtml(owner.name)}</a>`).join("")}</div></article>`).join("")||'<p class="detail-empty">Inga källhänvisningar är publicerade ännu.</p>';
  return html.replace('<span class="archive-count" id="sourceArchiveCount"></span>',`<span class="archive-count" id="sourceArchiveCount">${items.length} ${items.length===1?"unik källhänvisning":"unika källhänvisningar"} i arkivet</span>`).replace('<div id="sourceArchive" class="source-archive-list"></div>',`<div id="sourceArchive" class="source-archive-list">${cards}</div>`);
}
function relationshipPage(){
  const title = "Hur är vi släkt? - Nilsson/Bengtsson släktträd";
  const description = "Jämför två personer och följ den dokumenterade släktkedjan mellan dem i Nilsson/Bengtsson familjearkiv.";
  return setHead(template,{title,description,path:"/slaktskap/",jsonLd:{"@context":"https://schema.org","@type":"WebApplication","name":"Hur är vi släkt?","description":description,"url":`${SITE_URL}/slaktskap/`,"applicationCategory":"GenealogyApplication"}})
    .replace('<body class="page-home">','<body class="page-slaktskap">');
}
function journeyPage(){
  const title = "Historisk kartresa - Nilsson/Bengtsson släktträd";
  const description = "Följ släktingars dokumenterade livshändelser kronologiskt mellan gårdar, orter och socknar på en interaktiv karta.";
  return setHead(template,{title,description,path:"/kartresa/",jsonLd:{"@context":"https://schema.org","@type":"WebApplication","name":"Historisk kartresa","description":description,"url":`${SITE_URL}/kartresa/`,"applicationCategory":"GenealogyApplication"}})
    .replace('<body class="page-home">','<body class="page-kartresa">');
}
function storyPage(){
  const title="Berättelseläge - Nilsson/Bengtsson släktträd";
  const description="Läs dokumenterade livshistorier kapitel för kapitel med bilder, tidslinjer, platser och familjerelationer.";
  return setHead(template,{title,description,path:"/berattelser/",jsonLd:{"@context":"https://schema.org","@type":"WebApplication","name":"Berättelseläge",description,"url":`${SITE_URL}/berattelser/`,"applicationCategory":"GenealogyApplication"}})
    .replace('<body class="page-home">','<body class="page-berattelser">');
}
function contactPage(){
  const title = "Kontakt - Nilsson/Bengtsson släktträd";
  const description = "Kontakta Axel Nilsson med fotografier, berättelser, källor och rättelser till Nilsson/Bengtsson släktträd.";
  return setHead(template,{title,description,path:"/kontakt/",jsonLd:{"@context":"https://schema.org","@type":"ContactPage","name":"Kontakt",description,"url":`${SITE_URL}/kontakt/`}})
    .replace('<body class="page-home">','<body class="page-contact">');
}
function contributionPage(){
  const title = "Familjebidrag - Nilsson/Bengtsson släktträd";
  const description = "Dela berättelser, rättelser, fotografier, dokument och källor med Nilsson/Bengtsson-släktens familjearkiv.";
  return setHead(template,{title,description,path:"/familjebidrag/",jsonLd:{"@context":"https://schema.org","@type":"WebPage","name":"Familjebidrag","description":description,"url":`${SITE_URL}/familjebidrag/`}})
    .replace('<body class="page-home">','<body class="page-contribute">');
}
function writePage(path, html){
  const file = new URL(path.replace(/^\//, ""), ROOT);
  fs.mkdirSync(new URL("./", file), {recursive:true});
  fs.writeFileSync(file, html);
}

const emigrantPersonPaths=Object.entries(EMIGRANT_BRANCHES).flatMap(([branchId,branch])=>Object.keys(branch.people||{}).map(personId=>emigrantPersonUrl(branchId,personId)));
const paths = ["/","/upptack/","/personarkiv/","/slaktskap/","/kartresa/","/berattelser/","/gardar/","/galleri/","/kallor/","/emigranter/","/familjebidrag/","/kontakt/",...Object.keys(PEOPLE).map(personUrl),...PLACES.map(placeUrl),...Object.keys(EMIGRANT_BRANCHES).map(emigrantUrl),...emigrantPersonPaths];
writePage("upptack/index.html", discoveryPage());
writePage("personarkiv/index.html", archivePage("personarkiv"));
writePage("slaktskap/index.html", relationshipPage());
writePage("kartresa/index.html", journeyPage());
writePage("berattelser/index.html", storyPage());
writePage("gardar/index.html", archivePage("gardarkiv"));
writePage("galleri/index.html", galleryArchivePage());
writePage("kallor/index.html", sourceArchivePage());
writePage("emigranter/index.html", emigrantArchivePage());
writePage("familjebidrag/index.html", contributionPage());
writePage("kontakt/index.html", contactPage());
Object.keys(PEOPLE).forEach(id=>{
  const person = PEOPLE[id];
  const path = personUrl(id);
  const description = `${person.name}${person.born ? `, född ${person.born}` : ""}${person.place ? `, kopplad till ${person.place}` : ""}. Personsida i Nilsson/Bengtsson släktträd.`;
  writePage(`${path.slice(1)}index.html`, detailPage(personArticle(id),{title:`${person.name} - Nilsson/Bengtsson släktträd`,description,path,jsonLd:{"@context":"https://schema.org","@type":"Person","name":person.name,"alternateName":personAliases(person).length ? personAliases(person) : undefined,"birthDate":person.born || undefined,"deathDate":person.died || undefined,"description":person.story?.[0] || description,"url":`${SITE_URL}${path}`}}));
});
PLACES.forEach(place=>{
  const path = placeUrl(place);
  const description = `${place.name}${place.area ? ` i ${place.area}` : ""}. Gårdssida med historik, tidslinje och kopplade personer.`;
  writePage(`${path.slice(1)}index.html`, detailPage(placeArticle(place),{title:`${place.name} - gårdssida`,description,path,jsonLd:{"@context":"https://schema.org","@type":"Place","name":place.name,"alternateName":placeAliases(place).length ? placeAliases(place) : undefined,"description":place.note || description,"url":`${SITE_URL}${path}`}}));
});
Object.keys(EMIGRANT_BRANCHES).forEach(id=>{
  const branch = EMIGRANT_BRANCHES[id];
  const person = PEOPLE[branch.rootPersonId];
  if(!person) return;
  const path = emigrantUrl(id);
  const description = `${person.name}s emigrantgren med efterkommande, tidslinje, källor och ett separat släktträd.`;
  writePage(`${path.slice(1)}index.html`, detailPage(emigrantArticle(id),{title:`${person.name}s emigrantgren - Nilsson/Bengtsson släktträd`,description,path,jsonLd:{"@context":"https://schema.org","@type":"ProfilePage","name":`${person.name}s emigrantgren`,"description":branch.summary,"mainEntity":{"@type":"Person","name":person.name,"birthDate":person.born || undefined},"url":`${SITE_URL}${path}`}}));
  Object.keys(branch.people || {}).forEach(personId=>{
    const branchPerson=branch.people[personId];
    const personPath=emigrantPersonUrl(id,personId);
    const personDescription=branchPerson.summary||`${branchPerson.name}, person i ${person.name}s emigrantgren.`;
    writePage(`${personPath.slice(1)}index.html`,detailPage(emigrantPersonArticle(id,personId),{title:`${branchPerson.name} - ${person.name}s emigrantgren`,description:personDescription,path:personPath,jsonLd:{"@context":"https://schema.org","@type":"Person","name":branchPerson.name,"alternateName":branchPerson.aliases||undefined,"birthDate":branchPerson.born||undefined,"deathDate":branchPerson.died||undefined,"description":personDescription,"url":`${SITE_URL}${personPath}`}}));
  });
});

const today = new Date().toISOString().slice(0,10);
const urls = paths.map(path=>`  <url>\n    <loc>${SITE_URL}${path}</loc>\n    <lastmod>${today}</lastmod>\n  </url>`).join("\n");
fs.writeFileSync(new URL("sitemap.xml", ROOT), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
fs.writeFileSync(new URL("robots.txt", ROOT), `User-agent: *\nAllow: /\nDisallow: /admin/\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
console.log(`Generated ${paths.length} static pages and sitemap URLs for ${SITE_URL}`);

# Nilsson/Bengtsson släktträd

En interaktiv släktträdssida för Nilsson/Bengtsson-släkten, byggd för att samla personkort, gårdshistorik, platser, kartkopplingar och löpande forskningsnoteringar.

## Filer

- `index.html` – sidan som visas i webbläsaren
- `app.js` – interaktion, sök, personrutor, karta och zoom
- `data.js` – personer, relationer, platser och direktlinjer
- `emigrants.js` – separata emigrantgrenar som refererar till befintliga person-ID:n
- `emigrantgrenar/` – en fristående arbetsmarkdown per emigrantgren
- `slaktgrenar/` – arbetsmarkdown uppdelad på mammas sida och pappas sida
- `vercel.json` – gör att rena URL:er som `/personer/.../` och `/gardar/.../` fungerar på Vercel
- `sitemap.xml` och `robots.txt` – grund för indexering i sökmotorer
- `scripts/generate-sitemap.mjs` – bygger statiska HTML-sidor och sitemap när personer och gårdar ändras
- `personer/`, `gardar/`, `personarkiv/`, `galleri/` och `emigranter/` – förhandsrenderade sidor som kan läsas direkt av sökmotorer
- `admin/` – skyddat Familjearkiv för personer, gårdar, ändringar och användare

## Arkivsidor och administration

Person- och gårdssidorna har separata avsnitt för berättelse, tidslinje, relationer, bilder, källor och osäkerheter. Personarkivet kan filtreras på söktext, århundrade, plats, släktled och bevisstatus. Gårdsarkivet kan filtreras på söktext, typ och kartstatus.

Galleriarkivet på `/galleri/` samlar allt publicerat bildmaterial från person- och gårdskorten. Materialet kan filtreras som personbild, dokument, föremål eller gårds-/platsbild och varje post länkar tillbaka till personen eller platsen den tillhör. Bildkategori och bildtext redigeras tillsammans med galleriet i Familjearkivet.

Personer och platser har ett huvudnamn i `name` och flera sekundära namn i `aliases`. Namnändringar behåller postens stabila ID och slug. Det tidigare huvudnamnet sparas i `formerNames`, så äldre länkar, sökningar och automatiskt länkad löptext fortsätter hitta rätt post.

Emigrantarkivet på `/emigranter/` håller internationella sidogrenar utanför huvudträdets familjeenheter. Varje gren återanvänder rotpersonens befintliga person-ID och får en separat sida, datamodell och markdownfil för resan, livet i det nya landet, efterkommande, källor och öppna frågor.

Den publika webbplatsen är en ren läsvy. Redigering sker i Familjearkivet på `/admin/`, där Supabase-inloggning med e-postadress som användarnamn och lösenord samt databasens RLS-regler styr åtkomsten. Konton som tidigare använde e-postlänk kan välja lösenord via återställningslänken på inloggningssidan.

- `contributor` kan skapa ändringsförslag som skickas för granskning.
- `editor` kan redigera, granska och publicera personer och platser.
- `admin` kan dessutom hantera familjemedlemmarnas roller.

Adminadresser som `/admin/personer/` och `/admin/gardar/` skrivs om till adminappen av Vercel utan att URL:en ändras. Administrationsdelen har `noindex` och är även blockerad i `robots.txt`.

## Publicering

Det här är en statisk sida. På Vercel ska projektet publiceras utan build command och med denna mapp som projektets root.

Kör generatorn igen efter ändringar i grunddatan. Den skapar en HTML-sida för varje person och gård samt uppdaterar sitemap. Sätt `SITE_URL` till den riktiga domänen om sidan flyttas från Vercels standardadress.
## Gemensam databas

Webbplatsen använder Supabase för inloggning, gemensamma poster, roller och ändringshistorik. `data.js` ligger kvar som publicerbar grunddata och reserv för den publika läsvyn.

1. Skapa ett Supabase-projekt.
2. Öppna SQL Editor och kör migreringarna i nummerordning. För bildgallerier behövs `supabase/migrations/004_public_media_galleries.sql`, för säker borttagning `007_archive_deletions.sql`, för familjebidrag `008_family_contributions.sql`, för redaktörernas godkännandeflöde `009_editor_approval_workflow.sql` och för startsidans aktivitetsflöde `010_public_activity_feed.sql`.
3. Skapa den aktuella importfilen:

   ```bash
   node scripts/export-supabase-seed.mjs
   ```

   Kommandot skapar även `supabase/seed.sql`. Det säkraste manuella alternativet är att öppna filen, klistra in den i Supabase SQL Editor och köra den efter migreringen. Då behöver ingen hemlig nyckel lämna Supabase.

4. Importera grunddata från en betrodd dator. `SUPABASE_SERVICE_ROLE_KEY` får aldrig läggas i webbplatsen eller Git:

   ```bash
   SUPABASE_URL="https://PROJECT.supabase.co" \
   SUPABASE_SERVICE_ROLE_KEY="SERVICE_ROLE_KEY" \
   node scripts/import-supabase.mjs
   ```

5. Fyll i projektets URL och **publishable/anon key** i `supabase-config.js`. Den nyckeln är avsedd för webbläsaren och skyddas av RLS-reglerna i migreringen. Lägg aldrig `service_role`-nyckeln där.
6. Skapa ditt första konto via familjeinloggningen och ge det administratörsroll i SQL Editor:

   ```sql
   update public.profiles set role = 'admin' where id = 'DITT_USER_ID';
   ```

7. Distribuera funktionen som skickar redaktörsinbjudningar. Funktionen kontrollerar administratörens inloggning på serversidan och använder aldrig `service_role` i webbläsaren:

   ```bash
   supabase functions deploy invite-editor --project-ref DIN_PROJECT_REF
   supabase secrets set SITE_URL=https://axels-slakt.vercel.app --project-ref DIN_PROJECT_REF
   ```

Vanliga familjemedlemmar får rollen `contributor`. Redaktörer kan arbeta med personer, platser och bilder men deras ändringar sparas som förslag. Endast rollen `admin` kan godkänna och publicera dessa ändringar. Privata original kan lagras i `family-media`. Bilder som ska visas öppet i person- och gårdsgallerier laddas upp till `family-public-media`; redaktörers uppladdningar förblir opublicerade tills ändringsförslaget godkänns.

I Familjearkivets redigeringsvy visas galleriet som miniatyrer. En redaktör kan ladda upp JPG-, PNG- och WebP-bilder på högst 15 MB, skriva bildtext och skicka person- eller platskortet för godkännande. Befintliga externa bildlänkar stöds fortfarande.

### Integritet

Importen märker personer utan dödsdatum och med ett modernt födelseår som levande. De får synligheten `family` som utgångspunkt och visas därför bara för inloggade familjemedlemmar när databasen används. Kontrollera alltid denna markering innan webbplatsen publiceras.

### Viktiga filer

- `supabase/migrations/001_family_archive.sql` - tabeller, roller, RLS och bildlagring.
- `supabase/migrations/004_public_media_galleries.sql` - offentlig bildbehållare med skrivskydd för redaktörer.
- `supabase/migrations/007_archive_deletions.sql` - säker borttagning, städning av släktrelationer och spärr mot att äldre grunddata återkommer.
- `supabase/migrations/008_family_contributions.sql` - privata familjebidrag och bilagor med granskningskö.
- `supabase/migrations/009_editor_approval_workflow.sql` - adminstyrd publicering, redaktörskö och kontomejl.
- `supabase/migrations/010_public_activity_feed.sql` - integritetssäkrat flöde med senaste offentliga arkivändringar.
- `supabase/functions/invite-editor/index.ts` - säker e-postinbjudan för nya redaktörer.
- `scripts/export-supabase-seed.mjs` - gör en importerbar ögonblicksbild av `data.js`.
- `scripts/import-supabase.mjs` - importerar ögonblicksbilden till Supabase.
- `shared-data.js` - läser gemensamma poster, sköter inloggning och skickar ändringar.
- `supabase-config.js` - offentlig projektadress och publishable key.

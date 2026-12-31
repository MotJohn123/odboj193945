# Odboj v buňce

Mobilní webová výuková hra o domácím odboji v letech 1939–1945. Žáci se připojují pouze šestimístným kódem místnosti; nevyplňují jméno ani přezdívku.

## Nasazení na Vercel a Supabase

Nasazení se nastaví jednou. Potom žáci používají hlavní adresu webu a učitel otevře adresu `/admin`.

### 1. Připravte Supabase

1. Vytvořte projekt v Supabase a v **Authentication → Sign In / Providers** povolte **Anonymous sign-ins**.
2. Na počítači, kde máte tento projekt, otevřete PowerShell v jeho složce a spusťte:

   ```powershell
   npm install
   npx supabase login
   npx supabase link --project-ref VAS_PROJECT_REF
   npx supabase db push --remote
   npm run content:build
   npx supabase functions deploy private-content
   ```

   Příkaz pro nasazení funkce použije projekt propojený příkazem `supabase link`.

3. V Supabase otevřete **Project Settings → API** a připravte si Project URL, `anon`/publishable klíč a serverový `service_role`/secret klíč. `SUPABASE_URL` musí být základní Project URL bez `/rest/v1`. Pro `SUPABASE_SERVICE_ROLE_KEY` nepoužívejte veřejný `anon`/publishable klíč. `service_role`/secret nikdy nevkládejte do klientské proměnné s předponou `VITE_`.

   Migrace vytvářejí herní tabulky, bezpečnostní politiky, odebírají ukládání přezdívek a přidávají nastavitelné časy fází řízené databázovým serverem.
   Nová migrace také přidává omezené načtení soukromých údajů hráče přes jeho vlastní anonymní relaci; Edge Function pro karty rolí nepotřebuje service-role klíč.

Úplný [obsah.json](./supabase/functions/_shared/content.json) včetně rolí, tajných pokynů a individuální zpětné vazby zůstává na serveru. Veřejný herní soubor obsahuje jen společné situace, volby a komentáře.

### 2. Nasaďte web na Vercel

1. Nahrajte projekt do soukromého GitHub repozitáře, nebo jej připojte jiným podporovaným způsobem.
2. Na [vercel.com](https://vercel.com) zvolte **Add New → Project** a importujte repozitář.
3. V nastavení projektu ponechte root složku `./`. Použijte:
   - Build Command: `npm run build`
   - Output Directory: `dist`
   - Framework Preset: **Vite** (nebo **Other**, pokud se Vite nerozpozná)
4. V **Settings → Environment Variables** přidejte pro **Production**, **Preview** a podle potřeby **Development**:

   | Proměnná | Hodnota | Použití |
   | --- | --- | --- |
   | `VITE_SUPABASE_URL` | Supabase Project URL | Veřejná konfigurace klienta |
   | `VITE_SUPABASE_ANON_KEY` | Supabase `anon`/publishable klíč | Veřejný klientský klíč, chráněný pravidly RLS |
   | `SUPABASE_URL` | Stejná Supabase Project URL | Serverová funkce pro založení místnosti |
   | `SUPABASE_SERVICE_ROLE_KEY` | Supabase serverový `service_role` JWT nebo nový `sb_secret_...` klíč | Tajný klíč pouze pro Vercel funkci zakládající místnosti |
   | `ADMIN_PASSWORD` | Heslo učitele | Ověřuje je server; není součástí webového balíčku |
   | `ADMIN_SESSION_SECRET` | Náhodný řetězec alespoň 32 znaků | Podepisuje osmihodinovou HttpOnly relaci |

   Tajný řetězec lze v PowerShellu vygenerovat například:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

   Heslo ani `service_role` klíč neukládejte do repozitáře, `.env` s předponou `VITE_` ani do klientského kódu. Soubor [.env.example](./.env.example) obsahuje jen zástupné hodnoty.

5. Zvolte **Deploy**. Po každé změně proměnných prostředí spusťte nový deployment, protože `VITE_` proměnné se načítají při sestavení.
6. Otevřete nasazenou adresu. Hlavní stránka `/` nabízí pouze vstup pro žáky; učitelský panel je na `/admin`. Učitelská relace se po přihlášení drží v zabezpečené HttpOnly cookie po dobu 8 hodin.

Vercel konfigurace přepisuje `/admin` na aplikaci a zároveň ponechává `/api/*` pro serverové funkce. Pro místní práci na serverových API použijte `npx vercel dev`; samotné `npm run dev` spouští pouze Vite a Vercel API endpointy neposkytuje.

### 3. Před hodinou

1. Učitel otevře `https://VAS-ADRESA.vercel.app/admin`, přihlásí se a založí místnost.
2. Ukažte třídě šestimístný kód. Žáci na hlavní adrese zadají pouze kód a potvrdí ho klávesou Enter; žádné jméno ani přezdívku nepotřebují.
   Každá karta prohlížeče má vlastní anonymní relaci, takže při zkoušení použijte pro každého simulovaného hráče samostatnou kartu nebo zařízení.
3. V běžném režimu klikněte na **Automaticky rozdělit**; případné přesuny udělejte změnou buňky nebo role v seznamu. Buňka musí mít 4–5 hráčů, při čtyřech se nepoužije role 5. Pokud počet žáků nelze sestavit do čtveřic a pětic, aplikace nedovolí hru spustit.
4. Klikněte na **Spustit hru**. Všechny buňky procházejí stejnými fázemi současně. Čas a fázi počítá server; učitel může hru pozastavit, přidat 30 sekund nebo ručně postoupit.
5. Učitel vidí připojení, kdo v daném kole ještě nehlasoval, anonymní výsledky buněk, ukazatele a anonymní věty z 3. kola. Pro každou buňku lze zadat ústní otázku.
6. Po uplynutí jedné hodiny se zpřístupní tlačítko pro smazání celé místnosti včetně hlasů, anonymních hráčských záznamů a souhrnů.

Při zakládání místnosti může učitel nastavit délku startu a každé herní fáze. Hodnoty se zadávají v minutách po půl minutě (0,5–60 minut); server je uloží k místnosti a podle nich řídí čas. Výchozí herní fáze trvají dohromady 38 minut; po posledním kole se epilog a bodový souhrn zobrazí bez časovače. Zkušební režim zkrátí nastavené časy na 3 % (nejméně 2 sekundy) a po volbě čtyř či pěti simulovaných hráčů předvyplní jejich anonymní hlasy. Se čtyřmi hráči je první výsledek remíza; v dalších kolech simulovaný hráč nehlasuje. Testovací místnost nepoužívejte pro výuku.

Po úpravě serverových souborů znovu nasaďte Edge Function, aby se uplatnila CORS oprava:

```powershell
npx supabase functions deploy private-content --project-ref VAS_PROJECT_REF
```

## Zabezpečení a soukromí

- Učitelské heslo ověřuje serverová funkce; heslo se neposílá do JavaScriptového balíčku. Relace je uložena v HttpOnly cookie s příznaky `SameSite=Strict` a `Secure` v produkci.
- Zakládání místnosti používá výhradně serverovou funkci a Vercel proměnnou `SUPABASE_SERVICE_ROLE_KEY`. Přímé volání databázové funkce běžným žákovským klíčem je zakázané.
- Ostatní učitelské akce vyžadují náhodný tajný klíč místnosti. Soukromé role, hlasy a osobní zpětná vazba nejsou součástí veřejného herního souboru.
- Heslo uvedené pro učitelský vstup je sdílené heslo, nikoli osobní účet; změňte ho ve Vercel proměnné `ADMIN_PASSWORD`, pokud se rozšíří mimo učitele. Vercel proměnné nastavte jako tajné a přístup do projektu omezte na důvěryhodné správce.

## Herní texty a skórování

Upravitelné texty jsou v samostatných JSON souborech ve složce `data/`:

- `rounds.json` — situace, volby, tajné pokyny, komentáře, soukromá zpětná vazba a cesta k fotografii každého kola.
- `roles.json` — informace ke čtení buňce, tajné informace role, cíle osobních linií a cesta k fotografii role.
- `epilogues.json` — osudy rolí, závěrečné texty a tlačítka na další webové zdroje.
- `game-text.json` — společný text přechodu mezi generacemi.

Každý epilog role má pole `links` se seznamem objektů `{"label":"Popisek tlačítka","url":"https://..."}`. Bez odkazů ponechte prázdné pole `[]`; tlačítka se ukážou až na závěrečné obrazovce.

Fotografie nahrajte jako PNG a nahraďte placeholdery pod stejnou cestou a názvem: `public/images/rounds/round-1.png` až `round-6.png`, `public/images/roles/role-1.png` až `role-5.png` pro první generaci a `role-1-second.png`, `role-2-second.png`, `role-4-second.png`, `role-5-second.png` pro pokračovatele. Cesty jsou u každé generace v `roles.json`; role 3 se nemění. Názvy souborů neměňte. Po úpravě textů spusťte `npm run content:build`; aplikace vygeneruje veřejný herní obsah a soukromý obsah pro server. Veřejný soubor záměrně neobsahuje tajné pokyny, osobní cíle ani změny ukazatelů. Strukturu zachovejte jako platný JSON. Soubor `navrh_hry.md` zůstává historickým návrhem; pro změnu textů ve hře upravujte soubory v `data/`.

Na začátku každého kola získá buňka společné body za aktuální ukazatele: 6–8 přidá 1 bod, 9–10 přidá 2, hodnoty 1–3 odečtou 1 a nula odečte 2. Osobní bod role se přidá pouze tehdy, když její cílová volba zvítězí hlasováním buňky; při remíze nezíská bod nikdo. Po šestém kole se bez časovaného epilogu zobrazí závěrečný souhrn, společné body i osobní skóre role.

Návrh neuvádí individuální životopis druhogenerační civilní spojky ani prvogeneračního železničáře-archetypu. Jejich závěrečné texty se proto zobrazují jako obecné epilogy s označením, že nejde o individuální životopis.

## Kontrola

```powershell
npm test
npm run build
npm run test:security
```

Testy ověřují buňky se 4 a 5 hráči, remízu, nezapočtený chybějící hlas, bodování ukazatelů, cíle rolí, ukazatele 0–10 a ochranné hranice soukromého obsahu. `test:security` kontroluje kódová pravidla a migrační politiky; úplné ověření izolace v běžícím projektu vyžaduje nasazený Supabase projekt a dva samostatné anonymní testovací účty.

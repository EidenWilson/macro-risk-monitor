/* Expense tracker (Haushaltsbuch) for households, freelancers and sole traders.

   Everything runs in this browser. Bank exports are read with FileReader; payments are kept in this browser's storage
   once the visitor imports or adds something (the delete button removes them), and nothing is sent anywhere. The one
   connection is optional: a freelancer or sole trader can let the risk check on this site read yearly totals from this
   browser's storage, and the risk check then leaves its bad-year figure here (LINK below).

   Reading: any bank's CSV export. The delimiter, header row and columns are found by name (Sparkasse, ING, DKB, N26,
   comdirect, Commerzbank, Deutsche Bank, Postbank, Volksbank, Revolut and the like), German or English number and
   date formats, UTF-8 or Windows-1252. Pending payments are skipped. A file whose columns can't be found gets a short
   form to name them. Payments already imported are recognised, so overlapping exports can be loaded again.

   Sorting, in this order: (1) what the visitor chose before for the same payee, (2) rules for German shops, banks,
   insurers, landlords' and employers' payment texts, (3) a naive Bayes model trained on the visitor's own choices and
   the rule hits, used only when one of the payment's words has been seen almost only with its top category and that
   category is at least 70% likely (research/tracker/benchmark.mjs measured both on simulated statements).
   Anything else waits under "Not sorted". A choice for a payee that no rule knows is used for that payee's other
   payments too; overriding a rule asks first, since one shop (Amazon) sells many things.

   Overspending: a category's usual month is the median of up to six complete months before. In the running month the
   spending so far plus the usual rest of the month (from how this category usually spreads over a month) is
   compared with the usual month or the visitor's budget: flagged above 115% and €20. Also flagged: single payments far
   above the category's usual payment, regular payments that are new or went up, a low share of income kept, and
   payments not sorted yet. Rules compute every figure; the sentences only report them.

   Tax: general German rules for 2026, not advice on anyone's own case (sources in the page's method section). */
(() => {
'use strict';

const CORE = (() => {

/* ---------- text ---------- */
const fold = s => String(s ?? '').toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const STOP = new Set(('gmbh ag kg se ohg ug mbh co ev eg kgaa gbr sarl sca ltd inc llc bv nv sa spa srl plc und and the der die das des dem den fuer for ' +
  'von vom zum zur im in am an auf bei mit et cie sagt danke dankt ihr ihre einkauf bestellung kauf filiale fil nr no ref end to id kd kdnr kundennr ' +
  'mandat mandatsref mandatsreferenz glaeubiger glaeubigerid sepa basislastschrift lastschrift ueberweisung gutschrift dauerauftrag kartenzahlung ' +
  'karte debitk debit visa mastercard girocard maestro ec eur euro datum uhr www com de net org kaufumsatz arn folgenr verfalld ' +
  // places say nothing about what was bought
  'muenchen berlin hamburg koeln frankfurt main stuttgart duesseldorf leipzig dresden nuernberg hannover bremen essen dortmund bonn mannheim karlsruhe ' +
  'augsburg wiesbaden freiburg muenster aachen kiel regensburg wuerzburg ulm potsdam mainz heidelberg germany deutschland nl ie lu gb us').split(' '));
const tokens = s => { const out = new Set(); for (const w of fold(s).split(/[^a-z0-9]+/)) if (w.length > 1 && !STOP.has(w) && !/\d{3,}/.test(w) && !/^\d+$/.test(w)) out.add(w); return [...out]; };
// the shop behind a payment provider: "PayPal Europe" + "..., Ihr Einkauf bei Spotify AB" -> "spotify ab"
const PROC = /\b(paypal|klarna|sofort|giropay|stripe|adyen|mollie|unzer|sumup|zettle|payone|computop|concardis|nexi|worldline|ingenico|ratepay|riverty|afterpay|paydirekt|wero|apple pay|google pay|amazon payments)\b/;
function payeeOf(who, what) {
  const w = fold(who);
  if (w && !PROC.test(w)) return w;
  const p = fold(what);
  const m = p.match(/(?:ihr einkauf bei|einkauf bei|ihre bestellung bei|bestellung bei|zahlung an|purchase at|payment to)\s+([a-z0-9&+'. -]{2,40}?)(?=,|;| - | ihr | vom | am | \d{4,}|$)/);
  if (m) return m[1].trim();
  return w || p.split(/\/\/| \d{4,}|,/)[0].slice(0, 40);
}
// the name to show: the shop behind a payment provider ("Netflix International B.V. (PayPal)"), else the payee
function shownName(who, what) {
  if (!who || !PROC.test(fold(who))) return who || what || '';
  const m = String(what).match(/(?:ihr einkauf bei|einkauf bei|ihre bestellung bei|bestellung bei|zahlung an|purchase at|payment to)\s+(.{2,40}?)(?=,|;| - | ihr | vom | am | \d{4,}|$)/i);
  return m ? `${m[1].trim()} (${who.split(/[\s,.]/)[0]})` : who;
}
// a short key for the payee: its first two meaningful words ("REWE Markt GmbH//Muenchen/DE" -> "rewe markt")
const merchantOf = (who, what) => payeeOf(who, what).split(/\/\/| \d{4}-\d\d-\d\d| sagt danke| dankt\b/)[0]
  .split(/[^a-z0-9&+]+/).filter(x => x && !STOP.has(x) && !/\d{3,}/.test(x) && !/^\d+$/.test(x)).slice(0, 2).join(' ');

/* ---------- the chart of accounts ----------
   group: income, fixed (rent, contracts), living (variable), business (freelancers and sole traders only), saving,
   tax, neutral (own transfers, left out of every total). self: only for freelancers and sole traders. */
const CATS = [
  ['salary', 'income'], ['bizincome', 'income', 1], ['otherincome', 'income'],
  ['housing', 'fixed'], ['energy', 'fixed'], ['telecom', 'fixed'], ['insurance', 'fixed'], ['subscriptions', 'fixed'], ['loans', 'fixed'],
  ['groceries', 'living'], ['eatingout', 'living'], ['transport', 'living'], ['shopping', 'living'], ['health', 'living'], ['leisure', 'living'],
  ['work', 'living'], ['household', 'living'], ['childcare', 'living'], ['donations', 'living'], ['cash', 'living'], ['other', 'living'],
  ['biz_goods', 'business', 1], ['biz_equipment', 'business', 1], ['biz_premises', 'business', 1], ['biz_travel', 'business', 1],
  ['biz_meals', 'business', 1], ['biz_other', 'business', 1],
  ['savings', 'saving'], ['taxes', 'tax'], ['transfer', 'neutral'],
];
const GROUP = Object.fromEntries(CATS.map(c => [c[0], c[1]]));
const SELF_ONLY = new Set(CATS.filter(c => c[2]).map(c => c[0]));
const INCOME = new Set(CATS.filter(c => c[1] === 'income').map(c => c[0]));
const SPEND_GROUPS = ['fixed', 'living', 'business'];
const isSpend = c => SPEND_GROUPS.includes(GROUP[c]) || c === 'unsorted';
const catsFor = profile => CATS.filter(c => profile !== 'employee' || !c[2]).map(c => c[0]);

/* ---------- rules ----------
   On folded text (lower case, ä -> ae, ß -> ss). on: 'm' the payee (or the shop behind a payment provider),
   't' payee and payment text, 'a' those plus the bank's booking type. sign: 1 money in only, -1 money out only.
   cat: one category, or [employee, freelancer or sole trader]. First match wins, so specific names come first. */
const R = (re, cat, on = 'm', sign = 0) => ({re, cat, on, sign});
const RULES = [
  // 1. names a broader rule further down would get wrong
  R(/lohnsteuerhilfe|\bvlh\b|steuerring/, 'work', 't'),
  R(/aerzte (ohne grenzen|der welt)|aerzte fuer/, 'donations'),
  R(/aldi ?talk/, 'telecom'),
  R(/enbw mobility|ionity|\bladestation|\bladepunkt|chargepoint|maingau autostrom|shell recharge|supercharger/, 'transport'),
  R(/allianz arena|fc bayern|\bbvb\b|borussia dortmund/, 'leisure'),
  R(/amazon prime|prime video|amazon digital|amazon music|\baudible\b|kindle unlimited/, 'subscriptions'),
  R(/amazon web services|\baws\b/, ['subscriptions', 'biz_equipment']),
  R(/adobe stock|shutterstock|\bistock|getty images|depositphotos|envato|stocksy/, ['shopping', 'biz_goods']),
  R(/\btchibo\b/, 'shopping'),
  R(/(chemische|textil|express)[ -]?reinigung|waescherei/, 'other'),
  R(/minijob[ -]?zentrale|haushaltsscheck/, 'household', 't'),
  R(/berufshaftpflicht|betriebshaftpflicht|vermoegensschaden|hiscox|\bexali\b/, ['insurance', 'biz_other'], 't'),
  R(/(buero|atelier|praxis|gewerbe|laden|studio)[ -]?miete|miete (fuer )?(buero|atelier|praxis|gewerbe|laden)|gewerberaum|coworking|\bwework\b|design offices|mindspace|\bbetahaus\b|\bregus\b|impact hub|\bwerk1\b/, ['housing', 'biz_premises'], 't'),

  // 2. money in, taxes, savings, own transfers, cash, rent and loans: their words also turn up in shop texts
  R(/\b(gehalt|lohn|bezuege|besoldung|salary|payroll|rente|altersrente|versorgungsbezuege|pension)\b|rentenversicherung|\bdrv bund\b|rentenservice/, 'salary', 'a', 1),
  R(/finanzamt|steuerverwaltung|bundeskasse|staatsoberkasse|landeshauptkasse|einkommensteuer|umsatzsteuer|\blohnsteuer\b|kirchensteuer|gewerbesteuer|\best[ .-]?(vz|vorauszahlung)\b|\bust[ .-]?(va|vz|voranmeldung)\b|steuerzahlung|steuererstattung|steuernummer/, 'taxes', 't'),
  R(/sparplan|wertpapier|depotkonto|depot ?(gebuehr|uebertrag)|tagesgeld|festgeld|sparkonto|sparbrief|trade republic|scalable capital|consorsbank|flatex|smartbroker|justtrade|ing depot|comdirect depot|\bonvista\b|baader bank|vermoegenswirksam|bausparkasse|bausparvertrag|schwaebisch hall|wuestenrot|\briester\b|\bruerup\b|\betf\b/, 'savings', 't'),
  R(/umbuchung|\buebertrag\b|eigenuebertrag|kontouebertrag|internal transfer|zwischen eigenen konten|own account|n26 spaces?|\bvault\b|kreditkartenabrechnung|kreditkarte.{0,12}abrechnung|abrechnung.{0,12}kreditkarte|bargeldeinzahlung|\beinzahlung\b|\btop-?up\b/, 'transfer', 't'),
  R(/geldautomat|bargeldauszahlung|bargeld|\bgaa\b|\batm\b|cash withdrawal|abhebung|cash ?point|cash ?group/, 'cash', 'a', -1),
  R(/\bmiete\b|mietzahlung|kaltmiete|warmmiete|nebenkosten|betriebskosten|hausgeld|hausverwaltung|wohnungsverwaltung|immobilienverwaltung|vermieter|wohnungsbau|wohnungsgenossenschaft|baugenossenschaft|vonovia|deutsche wohnen|gewofag|gwg muenchen|leg (immobilien|wohnen)|grand city|heimstaden|degewo|howoge|gesobau|saga (gwg|unternehmen)|beitragsservice|rundfunkbeitrag|ard zdf|\bgez\b|grundsteuer|abwasser|wasserversorgung|wasserwerk|muellgebuehr|abfallgebuehr/, 'housing', 't'),
  R(/darlehen|\bkredit(rate|vertrag)?\b|ratenkredit|tilgung|annuitaet|santander consumer|targobank|creditplus|auxmoney|\bsmava\b|bon-?kredit|consors finanz|cofidis|easycredit|teambank|\bkfw\b|bundesverwaltungsamt|ratenkauf|ratenzahlung/, 'loans', 't'),

  // 3. shops and services, by the payee
  R(/\brewe\b|\bedeka\b|\be ?center\b|\baldi\b|\blidl\b|kaufland|\bnetto\b|\bpenny\b|\bnorma\b|\btegut\b|\bglobus\b|denns|alnatura|basic (ag|bio)|bio company|vollcorner|\bhit (markt|ullrich)\b|marktkauf|\bfamila\b|\bcombi\b|nahkauf|v-markt|feneberg|wasgau|rossmann|\bdm\b|dm-drogerie|\bbudni\b|\bmetro\b|\bselgros\b|hofpfisterei|rischart|baecker|backhaus|backstube|metzger|fleischerei|wochenmarkt|viktualienmarkt|\bflink\b|\bgetir\b|gorillas|\bpicnic\b|knuspr|bringmeister|supermarkt|biomarkt|bioladen|hofladen|getraenke|lebensmittel|feinkost|asia ?markt/, 'groceries'),
  R(/lieferando|\bwolt\b|uber ?eats|deliveroo|foodpanda|mcdonald|mc donald|burger king|\bkfc\b|\bsubway\b|starbucks|vapiano|dean ?& ?david|hans im glueck|block house|l'?osteria|nordsee|backwerk|coffee fellows|balzac|einstein (kaffee|coffee)|tim hortons|five guys|peter pane|pizza|ristorante|trattoria|osteria|restaurant|gasthaus|gasthof|gaststaette|wirtshaus|biergarten|brauhaus|braeuhaus|bierhalle|augustiner|paulaner|hofbraeuhaus|\bcafe\b|\bkaffee\b|kaffeehaus|bistro|imbiss|doener|kebab|\bsushi\b|\bramen\b|\bburger\b|\bbar\b|cocktail|kneipe|\bpub\b|kantine|\bmensa\b|studierendenwerk|studentenwerk|eiscafe|gelateria/, 'eatingout'),
  R(/\bmvg\b|\bmvv\b|db vertrieb|db fernverkehr|db regio|deutsche bahn|\bbahn\b|bahn\.de|\bdb\b|flixbus|flixtrain|\bbvg\b|\bhvv\b|\brmv\b|\bvrr\b|\bkvb\b|\bvvs\b|\bvgn\b|\bvbb\b|\bdvb\b|\blvb\b|\bvrs\b|ruhrbahn|rheinbahn|uestra|\bvag\b|\bvgf\b|deutschlandticket|d-ticket|\baral\b|\bshell\b|\besso\b|\bjet\b|totalenergies|total (tank|station)|\bagip\b|\beni\b|\bavia\b|\bomv\b|tankstelle|\borlen\b|\bhem\b|\buber\b|\bbolt\b|free ?now|\btaxi\b|\btier\b|\blime\b|\bvoi\b|\bsixt\b|europcar|\bavis\b|\bhertz\b|enterprise rent|share now|miles mobility|weshare|\bcambio\b|stadtmobil|flinkster|nextbike|call a bike|parkhaus|\bparken\b|parkgebuehr|parkschein|\bapcoa\b|contipark|q-park|easypark|park ?now|parkster|paybyphone|\badac\b|kfz-?steuer|hauptzollamt|\btuev\b|\bdekra\b|\bgtue\b|\ba\.?t\.?u\b|autowerkstatt|kfz-?werkstatt|reifen|vergoelst|euromaster|carglass|waschstrasse|autowasch|\bmaut\b|leasing/, 'transport'),
  R(/stadtwerke|\bswm\b|\be\.? ?on\b|vattenfall|\benbw\b|\brwe\b|eprimo|tibber|lichtblick|\byello\b|ostrom|octopus energy|naturstrom|gruenwelt|polarstern|naturenergie|mainova|rheinenergie|\bewe\b|\bn-ergie\b|\bentega\b|\bgasag\b|stromio|extraenergie|\bstrom\b|\bgas\b|fernwaerme|heizkosten|heizoel|energieversorg|energiedienst/, 'energy'),
  R(/telekom|t-mobile|vodafone|\bo2\b|telefonica|1 ?& ?1|1und1|congstar|freenet|mobilcom|debitel|\bfraenk\b|drillisch|simyo|winsim|blau ?(mobil|\.de)|netcologne|\bm-?net\b|kabel deutschland|\bpyur\b|tele columbus|lebara|lyca ?mobile|klarmobil|deutsche glasfaser|glasfaser|versatel/, 'telecom'),
  R(/versicherung|allianz|\baxa\b|\bhuk\b|huk-?coburg|huk24|\bergo\b|generali|debeka|signal iduna|\bdevk\b|\br ?\+ ?v\b|\bwgv\b|cosmos ?direkt|hanse ?merkur|\barag\b|\bdkv\b|barmenia|gothaer|\bzurich\b|swiss life|mecklenburgische|\bvhv\b|wuerttembergische|nuernberger|continentale|alte leipziger|\bverti\b|da direkt|getsafe|wefox|haftpflicht|hausrat|krankenkasse|\baok\b|\bbarmer\b|\btk\b|techniker krankenkasse|\bdak\b|\bikk\b|\bhkk\b|\bbkk\b|knappschaft|kuenstlersozialkasse|\bksk\b|ottonova|\bpkv\b|\bsbk\b|mobil krankenkasse|viactiv/, 'insurance'),
  R(/\bxbox\b|playstation plus|\bps plus\b|nintendo switch online/, 'subscriptions'),
  R(/\badobe\b|\bfigma\b|\bcanva\b|\bnotion\b|github|gitlab|atlassian|\bslack\b|zoom\.us|zoom video|google ?(workspace|gsuite|cloud)|\bgsuite\b|microsoft|\bmsft\b|office 365|dropbox|1password|lastpass|bitwarden|jetbrains|\bsketch\b|affinity|framer|webflow|squarespace|\bwix\b|\bionos\b|\bstrato\b|hetzner|all-?inkl|netcup|host ?europe|digitalocean|vercel|netlify|cloudflare|lexoffice|lexware|sevdesk|fastbill|\bdatev\b|\binwx\b|mailchimp|calendly|typeform|\bmiro\b|\bloom\b|grammarly|\bdeepl\b/, ['subscriptions', 'biz_equipment']),
  R(/netflix|spotify|disney|apple\.com|\bitunes\b|icloud|google (play|one|storage)|youtube|\bdazn\b|\bsky\b|wow tv|\brtl ?(\+|plus)|\bjoyn\b|paramount|crunchyroll|\bdeezer\b|\btidal\b|openai|chatgpt|anthropic|claude\.ai|midjourney|mcfit|\bfitx\b|urban ?sports|john reed|clever ?fit|fitness ?first|fitnessstudio|\bgym\b|easyfitness|holmes place|eversports|duolingo|babbel|blinkist|zeit (abo|verlag)|spiegel|sueddeutsche|\bfaz\b|handelsblatt|\bheise\b|patreon|twitch|parship|elitepartner|tinder|bumble|nordvpn|expressvpn|\bproton\b/, 'subscriptions'),
  R(/fiverr|upwork|\bmalt\b|freelancermap|99designs|flyeralarm|wir machen druck|saxoprint|onlineprinters|diedruckerei|druckerei|grosshandel/, ['shopping', 'biz_goods']),
  R(/buerobedarf|bueromarkt|buero ?bedarf|\bviking\b|\bstaples\b|otto office|memo ag/, ['shopping', 'biz_equipment']),
  R(/amazon|\bamzn\b|zalando|\bh ?& ?m\b|hennes|\bzara\b|otto (gmbh|versand|group)|otto\.de|\bikea\b|media ?markt|\bsaturn\b|about ?you|primark|decathlon|tk ?maxx|\bdouglas\b|\bebay\b|kleinanzeigen|vinted|\bshein\b|\btemu\b|aliexpress|apple (store|retail)|galeria|karstadt|kaufhof|\bc ?& ?a\b|deichmann|snipes|thalia|hugendubel|\bdepot\b|\bobi\b|bauhaus|hornbach|\btoom\b|hagebau|baumarkt|\bconrad\b|cyberport|notebooksbilliger|\balternate\b|bonprix|peek ?& ?cloppenburg|breuninger|ludwig beck|jack ?& ?jones|esprit|s\.oliver|tom tailor|uniqlo|\bmango\b|bershka|pull ?& ?bear|new yorker|foot ?locker|\bnike\b|adidas|\bpuma\b|rituals|\blush\b|flaconi|notino|thomann|mytoys|smyths|spielwaren|fressnapf|zooplus|blumen|florist|buchhandlung|xxxlutz|\bporta\b|\bpoco\b|\bjysk\b|\broller\b|\bkik\b|woolworth|\baction\b|nanu-?nana|\bhema\b|pandora|swarovski/, 'shopping'),
  R(/apotheke|pharmacy|docmorris|shop-?apotheke|redcare|medpex|sanicare|aponeo|mycare|\barzt\b|aerzt|zahnarzt|kieferorthop|praxis (dr|fuer)|\bdr\.? ?med\b|\bklinik|krankenhaus|physio|osteopath|heilpraktiker|\boptik|optiker|fielmann|\bapollo\b|mister spex|brillen|hoerakustik|hoergeraet|\blabor\b|laboratorium|psychotherap|ergotherap|logopaed|podolog|sanitaetshaus/, 'health'),
  R(/\bkino\b|cinema|cinemaxx|cineplex|\buci\b|mathaeser|theater|\boper\b|staatsoper|philharmonie|museum|eventim|ticketmaster|reservix|muenchen ticket|booking\.com|\bbooking\b|airbnb|expedia|\bhotel|hostel|lufthansa|ryanair|eurowings|easyjet|condor|tuifly|\btui\b|wizz ?air|vueling|\bklm\b|air france|turkish airlines|pegasus|sunexpress|ab-in-den-urlaub|holidaycheck|opodo|steampowered|\bsteam\b|playstation|nintendo|epic games|blizzard|bowling|freibad|hallenbad|schwimmbad|therme|\bzoo\b|tierpark|olympiapark|sportverein|turnverein|\btsv\b|musikschule|tanzschule|kletter|boulder|\bski\b|skipass|bergbahn|getyourguide|\bkayak\b|\bomio\b|trainline|blablacar|freizeitpark|legoland|europa-?park|escape ?room|konzert|festival|\bverein\b|minigolf/, 'leisure'),

  // 4. words in the payment text
  R(/gewerkschaft|ver\.?di|\big (metall|bce|bau)\b|\bgew\b|\bdbb\b|marburger bund|\bngg\b|udemy|coursera|linkedin learning|fachliteratur|\bvhs\b|volkshochschule|ihk akademie|fortbildung|weiterbildung|seminar|schulung|lehrgang|berufskleidung|arbeitskleidung|taxfix|wiso steuer|smartsteuer|steuergo/, ['work', 'biz_other'], 't'),
  R(/steuerberat/, ['work', 'biz_other'], 't'),
  R(/rechtsanwalt|\banwalt|kanzlei|\bnotar|\bihk\b|industrie- und handelskammer|handelskammer|handwerkskammer|google ?ads|meta ads|facebook ads|\bfacebk\b|vistaprint/, ['other', 'biz_other'], 't'),
  R(/linkedin|\bxing\b/, ['subscriptions', 'biz_other'], 't'),
  R(/reisekosten|dienstreise|geschaeftsreise/, ['transport', 'biz_travel'], 't'),
  R(/bewirtung/, ['eatingout', 'biz_meals'], 't'),
  R(/handwerker|reinigungs ?(service|dienst|firma)|gebaeudereinigung|putzfrau|putzhilfe|haushaltshilfe|helpling|book ?a ?tiger|hausmeister|schornsteinfeger|kaminkehrer|\belektro(?!nik)|sanitaer|installateur|heizungsbau|\bmaler(meister|betrieb)?\b|schreiner|tischler|dachdecker|gaertner|gartenpflege|gartenbau|landschaftsbau|umzug|schluesseldienst|rohrreinigung|fensterputz|fensterreinigung|winterdienst|hauswart|pflegedienst|\bfliesen|parkett|bodenleger/, 'household', 't'),
  R(/\bkita\b|kindertagesst|kindergarten|kinderkrippe|\bkrippe\b|tagesmutter|tagesvater|kindertagespflege|kinderbetreuung|\bhort\b|elternbeitrag|kitagebuehr|betreuungsgebuehr|ganztagsbetreuung|mittagsbetreuung|\bkiga\b|babysitter/, 'childcare', 't'),
  R(/\bspende|spendenkonto|unicef|aerzte ohne grenzen|\bmsf\b|\bwwf\b|greenpeace|caritas|diakonie|rotes kreuz|\bdrk\b|misereor|brot fuer die welt|sos-?kinderdo|plan international|amnesty|\bnabu\b|bund naturschutz|welthungerhilfe|save the children|malteser|johanniter|\btafel\b|wikimedia|betterplace|gofundme|tierschutz|tierheim|krebshilfe|kindernothilfe|world vision|sea-?watch|kirchengemeinde/, 'donations', 't'),
  R(/kontofuehrung|kontoentgelt|entgelt ?(fuer )?kontofuehrung|rechnungsabschluss|\babschluss\b|sollzins|zinsen ?soll|ueberziehungszins|dispozins|kartenentgelt|kartengebuehr|jahresgebuehr|bankgebuehr|bankentgelt|entgeltabrechnung|\bporto\b|deutsche post|\bdhl\b|\bhermes\b|\bdpd\b|\bgls\b|\bups\b|hundesteuer/, 'other', 'a', -1),
  R(/rechnung|invoice|honorar|\bre[ .-]?nr|rechnungsnr|\brg[ .-]?nr|\bre-?\d{2,}|auftrag|projekt/, ['otherincome', 'bizincome'], 't', 1),
  R(/erstattung|rueckerstattung|gutschrift|cashback|refund|rueckzahlung|zinsgutschrift|\bzinsen\b|dividende|ertraegnis|ausschuettung|kindergeld|familienkasse|elterngeld|bafoeg|wohngeld|buergergeld|jobcenter|agentur fuer arbeit|bundesagentur|krankengeld|unterhalt/, 'otherincome', 't', 1),
  R(/mitgliedsbeitrag|mitgliedschaft/, 'leisure', 't', -1),
];
const RULE_WORDS = RULES.reduce((n, r) => n + r.re.source.split('|').length, 0);
function ruleCat(x, self) {
  for (const r of RULES) {
    if (r.sign && Math.sign(x.a) !== r.sign) continue;
    const text = r.on === 'm' ? x._mt : r.on === 't' ? x._tt : x._at;
    if (!r.re.test(text)) continue;
    const c = Array.isArray(r.cat) ? r.cat[self ? 1 : 0] : r.cat;
    if (INCOME.has(c) && x.a < 0) continue;
    return c;
  }
  return null;
}
function prep(x) {   // folded texts and features, kept out of storage
  if (x._mt !== undefined) return x;
  const who = fold(x.who), what = fold(x.what), kind = fold(x.kind);
  x.m = x.m || merchantOf(x.who, x.what);
  x._mt = (who + ' ' + payeeOf(x.who, x.what)).trim();
  x._tt = (who + ' ' + what).trim();
  x._at = (x._tt + ' ' + kind).trim();
  const f = new Set();
  tokens(x.m).forEach(w => f.add('m:' + w));
  tokens(x.who).forEach(w => f.add('p:' + w));
  tokens(x.what).forEach(w => f.add('w:' + w));
  tokens(x.kind).forEach(w => f.add('k:' + w));
  tokens(x.bc).forEach(w => f.add('b:' + w));
  const v = Math.abs(x.a);
  f.add(x.a < 0 ? 's:-' : 's:+');
  f.add('a:' + (v < 10 ? 0 : v < 30 ? 1 : v < 100 ? 2 : v < 300 ? 3 : v < 1000 ? 4 : 5) + (x.a < 0 ? '-' : '+'));
  const day = +x.d.slice(8);
  f.add('d:' + (day <= 5 ? 'start' : day >= 25 ? 'end' : 'mid'));
  if (x.src === 'manual') f.add('src:cash');
  x._f = [...f];
  return x;
}
const strip = x => { const o = {}; for (const k in x) if (k[0] !== '_') o[k] = x[k]; return o; };

/* ---------- learning ----------
   Multinomial naive Bayes over the words of the payee, the payment text and the booking type, the sign, the size of
   the amount and the part of the month. Trained on the visitor's own choices (weight 1) and the rule hits (weight
   RULE_W); its own guesses never train it. Laplace smoothing ALPHA. */
const MODEL = {ALPHA: 0.5, RULE_W: 0.3, MIN_P: 0.7, MIN_N: 12, EVIDENCE: true, PURITY: 0.9};
function newModel() { return {n: 0, docs: {}, tot: {}, cnt: {}, vocab: new Map()}; }
function learn(M, x, c, w) {
  M.V = null; M.n += w; M.docs[c] = (M.docs[c] || 0) + w;
  const cnt = M.cnt[c] || (M.cnt[c] = new Map());
  for (const f of x._f) { cnt.set(f, (cnt.get(f) || 0) + w); M.tot[c] = (M.tot[c] || 0) + w; M.vocab.set(f, (M.vocab.get(f) || 0) + w); }
}
function guess(M, x, classes) {
  if (M.n < MODEL.MIN_N) return null;
  if (M.V == null) { M.V = 0; for (const v of M.vocab.values()) if (v > 1e-9) M.V++; }
  const V = M.V;
  const K = classes.length, a = MODEL.ALPHA, sc = [];
  for (const c of classes) {
    if (!(M.docs[c] > 1e-9)) continue;
    let s = Math.log((M.docs[c] + 1) / (M.n + K));
    const cnt = M.cnt[c], tot = M.tot[c] || 0;
    for (const f of x._f) { if (!(M.vocab.get(f) > 1e-9)) continue; s += Math.log(((cnt.get(f) || 0) + a) / (tot + a * V)); }
    sc.push([c, s]);
  }
  if (!sc.length) return null;
  sc.sort((p, q) => q[1] - p[1]);
  // a guess needs evidence: one of the payment's own words (payee, text, the bank's category) seen almost only (PURITY)
  // with that category. Without it naive Bayes falls back on the most common category for card payments of that size,
  // which is no reason; with "mostly" (50%) a district in the payee's name ("PASING") is taken for the supermarket
  // there. research/tracker/benchmark.md has the numbers.
  const best = sc[0][0], cnt = M.cnt[best];
  if (MODEL.EVIDENCE && !x._f.some(f => /^[mpwb]:/.test(f) && (cnt.get(f) || 0) >= 0.9 && (cnt.get(f) || 0) >= MODEL.PURITY * M.vocab.get(f))) return null;
  let z = 0; for (const [, s] of sc) z += Math.exp(s - sc[0][1]);
  return {cat: best, p: 1 / z};
}
const classesFor = (x, profile) => catsFor(profile).filter(c => !(x.a < 0 && INCOME.has(c)) && !(x.a > 0 && c === 'cash'));

/* payee memory: what the visitor chose for each payee. It decides for payees no rule knows; for a payee a rule knows
   only after the visitor said "all payments from this payee" (force). */
function memoryOf(S) {
  const mem = new Map();
  for (const x of S.tx) if (x.how === 'user' && x.m) {
    const e = mem.get(x.m) || {c: {}, last: {}, force: false};
    e.c[x.cat] = (e.c[x.cat] || 0) + 1; e.last[x.cat] = x.d > (e.last[x.cat] || '') ? x.d : e.last[x.cat];
    mem.set(x.m, e);
  }
  for (const m of S.force || []) if (mem.has(m)) mem.get(m).force = true;
  return mem;
}
const memPick = e => { let best = null; for (const c in e.c) if (e.c[c] > 0 && (!best || e.c[c] > e.c[best] || (e.c[c] === e.c[best] && e.last[c] > e.last[best]))) best = c; return best; };

// sort every payment the visitor hasn't sorted. Returns the model, for the measure of how well it sorts
function sortAll(S) {
  const self = S.profile !== 'employee';
  for (const x of S.tx) { prep(x); if (x._self !== self) { x._r = ruleCat(x, self); x._self = self; } }
  const mem = memoryOf(S), M = newModel();
  for (const x of S.tx) {
    if (x.how === 'user' && x.cat) learn(M, x, x.cat, 1);
    else if (x._r) learn(M, x, x._r, MODEL.RULE_W);
  }
  for (const x of S.tx) {
    if (x.how === 'user') continue;
    const e = x.m && mem.get(x.m);
    if (e && (!x._r || e.force)) { x.cat = memPick(e); x.how = 'memory'; x.p = null; continue; }
    if (x._r) { x.cat = x._r; x.how = 'rule'; x.p = null; continue; }
    const g = guess(M, x, classesFor(x, S.profile));
    if (g && g.p >= MODEL.MIN_P) { x.cat = g.cat; x.how = 'model'; x.p = g.p; }
    else { x.cat = null; x.how = null; x.p = null; }
  }
  return M;
}
// one payment, as if it were new: memory, rules, model (used for leave-one-out and for the quick-add form)
function predictOne(x, S, mem, M) {
  prep(x);
  const self = S.profile !== 'employee', r = ruleCat(x, self), e = x.m && mem.get(x.m);
  if (e && memPick(e) && (!r || e.force)) return {cat: memPick(e), how: 'memory'};
  if (r) return {cat: r, how: 'rule'};
  const g = guess(M, x, classesFor(x, S.profile));
  return g && g.p >= MODEL.MIN_P ? {cat: g.cat, how: 'model', p: g.p} : {cat: null, how: null};
}
/* ---------- reading bank exports ---------- */
function decode(buf) {   // UTF-8, or Windows-1252 (Sparkasse and older exports)
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  try { return new TextDecoder('utf-8', {fatal: true}).decode(b); } catch (e) { return new TextDecoder('windows-1252').decode(b); }
}
function splitCSV(text, delim) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell.trim() === '') { q = true; cell = ''; }
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
function sniff(text) {
  const lines = text.split(/\r?\n/).slice(0, 80);
  let best = ';', score = -1;
  for (const d of [';', ',', '\t']) {
    const freq = {};
    for (const l of lines) { const n = splitCSV(l, d)[0]?.length || 0; if (n >= 3) freq[n] = (freq[n] || 0) + 1; }
    const top = Object.entries(freq).sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    const s = top ? top[1] * Math.min(+top[0], 12) : 0;
    if (s > score) { score = s; best = d; }
  }
  return best;
}
const head = h => fold(h).replace(/[*"]/g, '').replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim();
const COLS = {
  date: ['buchungstag', 'buchungsdatum', 'buchung', 'booking date', 'completed date', 'datum', 'date', 'transaction date', 'belegdatum', 'started date'],
  vdate: ['wertstellung', 'valutadatum', 'valuta', 'wertstellungsdatum', 'value date', 'wert'],
  amount: ['betrag', 'umsatz in eur', 'betrag in eur', 'umsatz', 'amount', 'betrag eur', 'betrag in euro', 'summe'],
  debit: ['soll', 'debit', 'belastung', 'ausgang', 'money out', 'paid out'],
  credit: ['haben', 'credit', 'eingang', 'money in', 'paid in'],
  sh: ['soll/haben', 's/h', 'soll haben'],
  payee: ['zahlungsempfaengerin', 'zahlungsempfaenger'],
  payer: ['zahlungspflichtiger', 'zahlungspflichtige'],
  who: ['beguenstigter/zahlungspflichtiger', 'begunstigter/zahlungspflichtiger', 'auftraggeber/empfaenger', 'beguenstigter / auftraggeber', 'begunstigter / auftraggeber',
    'auftraggeber / beguenstigter', 'name zahlungsbeteiligter', 'zahlungsbeteiligter', 'empfaenger/zahlungspflichtiger', 'empfaenger', 'auftraggeber',
    'partner name', 'payee', 'name', 'counterparty', 'merchant', 'gegenkonto name', 'description'],
  what: ['verwendungszweck', 'payment reference', 'reference', 'buchungsdetails', 'beschreibung', 'memo', 'notes', 'notiz', 'zweck', 'details', 'text', 'narrative', 'particulars', 'transaction description'],
  kind: ['buchungstext', 'umsatzart', 'vorgang', 'transaktionstyp', 'umsatztyp', 'type', 'transaction type', 'art'],
  bal: ['saldo nach buchung', 'saldo', 'kontostand', 'balance'],
  cur: ['waehrung', 'currency'],
  status: ['status', 'state'],
  fee: ['fee', 'gebuehr', 'gebuehren'],
  bc: ['kategorie', 'category'],
  iban: ['kontonummer/iban', 'iban / kontonummer', 'iban zahlungsbeteiligter', 'partner iban', 'iban'],
};
function mapHeader(row) {
  const h = row.map(head), cols = {};
  for (const k of Object.keys(COLS)) for (const a of COLS[k]) { const i = h.indexOf(a); if (i >= 0 && !Object.values(cols).includes(i)) { cols[k] = i; break; } }
  // comdirect and Commerzbank write payee and purpose into "Buchungstext"; the booking type is "Vorgang" or "Umsatzart"
  if (cols.who == null && cols.what == null && cols.payee == null && h.includes('buchungstext')) {
    cols.what = h.indexOf('buchungstext');
    const k = ['vorgang', 'umsatzart'].map(a => h.indexOf(a)).find(i => i >= 0);
    if (k != null) cols.kind = k; else delete cols.kind;
  }
  return cols;
}
const hasCols = c => (c.date != null || c.vdate != null) && (c.amount != null || c.debit != null || c.credit != null);
function toNum(s, delim) {
  if (s == null) return null;
  let t = String(s).replace(/[€\s  ]|eur/gi, '').replace(/[−–]/g, '-');
  if (!t || t === '-') return null;
  let neg = false;
  if (/[-]$/.test(t)) { neg = true; t = t.slice(0, -1); }
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  if (/[sS]$/.test(t)) { neg = true; t = t.slice(0, -1); } else if (/[hH]$/.test(t)) t = t.slice(0, -1);
  const lc = t.lastIndexOf(','), ld = t.lastIndexOf('.');
  if (lc > -1 && ld > -1) t = lc > ld ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else if (lc > -1) t = delim === ',' && /^-?\d{1,3}(,\d{3})+$/.test(t) ? t.replace(/,/g, '') : t.replace(',', '.');
  else if (ld > -1 && delim === ';' && /^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  const v = Number(t);
  return Number.isFinite(v) ? (neg ? -Math.abs(v) : v) : null;
}
const iso = (y, m, d) => (m >= 1 && m <= 12 && d >= 1 && y > 1990 && y < 2100 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate()) ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
function parseDate(s) {
  s = String(s ?? '').trim(); let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return iso(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})\b/))) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\b/))) return iso(+m[3], +m[2], +m[1]);
  return null;
}
const SKIP_STATUS = /vorgemerkt|pending|reverted|declined|failed|abgelehnt|storniert|offen/i;
const SUMMARY = /^(anfangssaldo|endsaldo|kontostand|alter kontostand|neuer kontostand|saldo|opening balance|closing balance|summe)\b/i;
/* rows -> payments. cols may come from the mapping form. Returns {tx, skipped: {pending, currency, other}, cols, head} */
function readRows(rows, delim, cols, headIdx) {
  const tx = [], skipped = {pending: 0, currency: 0, other: 0};
  for (const row of rows.slice(headIdx + 1)) {
    if (row.length < 2 || row.every(c => !String(c).trim())) continue;
    const g = k => cols[k] != null ? String(row[cols[k]] ?? '').trim() : '';
    if (cols.status != null && SKIP_STATUS.test(g('status'))) { skipped.pending++; continue; }
    const d = parseDate(g('date')) || parseDate(g('vdate'));
    if (!d) { if (/offen|vorgemerkt/i.test(g('date'))) skipped.pending++; else skipped.other++; continue; }
    let a = null;
    if (cols.debit != null || cols.credit != null) {
      const dv = toNum(g('debit'), delim), cv = toNum(g('credit'), delim);
      if (dv != null || cv != null) a = (cv || 0) - Math.abs(dv || 0);
    }
    if (a == null && cols.amount != null) a = toNum(g('amount'), delim);
    if (a == null) { skipped.other++; continue; }
    if (cols.sh != null && /^s/i.test(g('sh'))) a = -Math.abs(a);
    const cur = g('cur');
    if (cur && !/^(eur|€)$/i.test(cur)) { skipped.currency++; continue; }
    if (cols.fee != null) { const f = toNum(g('fee'), delim); if (f) a -= Math.abs(f); }
    a = Math.round(a * 100) / 100;
    let who = cols.payee != null || cols.payer != null ? (a < 0 ? g('payee') || g('who') : g('payer') || g('who')) : g('who');
    let what = g('what');
    const kind = g('kind');
    const cd = what.match(/(?:auftraggeber|empfaenger|empfänger):\s*(.+?)\s+(?:buchungstext|kto\/iban|iban|ref\.)/i);   // comdirect
    if (!who && cd) { who = cd[1]; what = what.replace(/^.*?buchungstext:\s*/i, '').replace(/\s+ref\..*$/i, ''); }
    if (!who && !what && !kind) { skipped.other++; continue; }
    if (SUMMARY.test((who || what || kind).trim()) && !g('payee') && !g('payer')) { skipped.other++; continue; }
    const x = {d, a, who: who.replace(/\s+/g, ' ').trim(), what: what.replace(/\s+/g, ' ').trim(), kind};
    const bal = toNum(g('bal'), delim); if (bal != null && cols.bal != null) x.bal = bal;
    if (g('bc')) x.bc = g('bc');
    if (g('iban')) x.iban = g('iban').replace(/\s+/g, '');
    tx.push(x);
  }
  return {tx, skipped};
}
function parseBank(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const delim = sniff(text), rows = splitCSV(text, delim);
  let hi = -1, cols = null;
  for (let i = 0; i < Math.min(rows.length, 60); i++) { const c = mapHeader(rows[i]); if (hasCols(c)) { hi = i; cols = c; break; } }
  if (hi < 0) return {error: 'cols', rows: rows.slice(0, 40), delim};
  const r = readRows(rows, delim, cols, hi);
  return {...r, delim, cols, head: rows[hi], hi, rows};
}
// a stable id: date, amount, payee and text, and the n-th time the same payment appears in one file
function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36); }
function keyOf(x) { return fnv(`${x.d}|${x.a.toFixed(2)}|${fold(x.who).slice(0, 30)}|${fold(x.what).slice(0, 60)}`); }
function withIds(list) {
  const seen = {};
  for (const x of list) { const k = keyOf(x); seen[k] = (seen[k] || 0) + 1; x.id = `${x.d}:${k}:${seen[k]}`; }
  return list;
}

/* ---------- dates ---------- */
const ymOf = d => d.slice(0, 7);
const dim = ym => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
const addM = (ym, n) => { const t = +ym.slice(0, 4) * 12 + +ym.slice(5, 7) - 1 + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`; };
const mdiff = (a, b) => (+b.slice(0, 4) * 12 + +b.slice(5, 7)) - (+a.slice(0, 4) * 12 + +a.slice(5, 7));
const days = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const shiftDate = (d, n) => { const ym = addM(ymOf(d), n); return `${ym}-${String(Math.min(+d.slice(8), dim(ym))).padStart(2, '0')}`; };
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };

/* ---------- figures ---------- */
const r2 = v => Math.round(v * 100) / 100;
function monthFig(txs, ym) {
  const f = {ym, inc: {}, out: {}, tax: 0, taxVat: 0, sav: 0, n: 0, unsorted: 0, cashW: 0, cashM: 0, byDay: {}};
  for (const x of txs) {
    f.n++;
    const c = x.cat;
    if (!c) { f.unsorted++; if (x.a > 0) f.inc.unsorted = (f.inc.unsorted || 0) + x.a; else add(f, 'unsorted', -x.a, x); continue; }
    const g = GROUP[c];
    if (g === 'income') f.inc[c] = (f.inc[c] || 0) + x.a;
    else if (g === 'saving') f.sav -= x.a;
    else if (g === 'tax') { f.tax -= x.a; if (/umsatzsteuer|\bust\b/.test(fold(x.who + ' ' + x.what))) f.taxVat -= x.a; }
    else if (g === 'neutral') continue;
    else if (c === 'cash' && x.src !== 'manual') { f.cashW -= x.a; const d = +x.d.slice(8); (f.byDay.cash || (f.byDay.cash = {}))[d] = (f.byDay.cash[d] || 0) - x.a; }
    else { add(f, c, -x.a, x); if (x.src === 'manual' && x.a < 0) f.cashM -= x.a; }
  }
  const cash = Math.max(0, f.cashW - f.cashM);   // cash withdrawn, less the cash payments entered by hand
  if (cash) f.out.cash = (f.out.cash || 0) + cash;
  f.income = sum(Object.values(f.inc));
  f.spend = sum(Object.values(f.out));
  for (const g of SPEND_GROUPS) f[g] = sum(Object.entries(f.out).filter(([c]) => GROUP[c] === g).map(e => e[1]));
  f.living += (f.out.unsorted || 0);
  f.left = f.income - f.spend - f.tax;
  f.rate = f.income > 0 ? f.left / f.income : null;
  return f;
}
function add(f, c, v, x) {
  f.out[c] = (f.out[c] || 0) + v;
  const d = +x.d.slice(8); (f.byDay[c] || (f.byDay[c] = {}))[d] = (f.byDay[c][d] || 0) + v;
}
const sum = a => a.reduce((s, v) => s + v, 0);
// all months, oldest first, with which ones are complete (the first month counts if it starts in its first week)
function index(S, today) {
  const by = {};
  for (const x of S.tx) (by[ymOf(x.d)] || (by[ymOf(x.d)] = [])).push(x);
  const yms = Object.keys(by).sort();
  if (!yms.length) return {yms: [], fig: {}, complete: new Set(), first: null, last: null, lastDate: null};
  const first = yms[0], last = yms[yms.length - 1];
  const all = []; for (let m = first; m <= last; m = addM(m, 1)) all.push(m);
  const dates = S.tx.map(x => x.d).sort(), firstDate = dates[0], lastDate = dates[dates.length - 1];
  const fig = Object.fromEntries(all.map(m => [m, monthFig(by[m] || [], m)]));
  const complete = new Set(all.filter(m => m < last && (m > first || +firstDate.slice(8) <= 7)));
  if (today && ymOf(today) > last && +lastDate.slice(8) >= dim(last) - 4) complete.add(last);   // a month that is over and was exported to its end
  return {yms: all, fig, complete, first, last, firstDate, lastDate};
}
// the usual month: median of up to six complete months before ym (at least three)
function usualOf(I, ym, pick) {
  const vals = [];
  for (let m = addM(ym, -1); vals.length < 6 && m >= I.first; m = addM(m, -1)) if (I.complete.has(m)) vals.push(pick(I.fig[m]));
  return vals.length >= 3 ? median(vals) : null;
}
// how a category usually spreads over the month: the share spent by day d (median over the same months)
function spreadOf(I, ym, c, d) {
  const vals = [];
  for (let m = addM(ym, -1); vals.length < 6 && m >= I.first; m = addM(m, -1)) {
    if (!I.complete.has(m)) continue;
    const f = I.fig[m], tot = f.out[c] || 0;
    if (tot <= 0) continue;
    let s = 0; for (const k in f.byDay[c] || {}) if (+k <= d) s += f.byDay[c][k];
    vals.push(Math.min(1, Math.max(0, s / tot)));
  }
  return vals.length >= 3 ? median(vals) : d / dim(ym);
}

/* ---------- regular payments ---------- */
function regulars(S, end) {
  const groups = new Map();
  for (const x of S.tx) if (x.a < 0 && x.m && x.cat !== 'transfer' && x.cat !== 'cash' && x.src !== 'manual') { const g = groups.get(x.m); if (g) g.push(x); else groups.set(x.m, [x]); }
  const out = [];
  for (const [m, xs] of groups) {
    if (xs.length < 2) continue;
    xs.sort((p, q) => p.d < q.d ? -1 : p.d > q.d ? 1 : 0);
    const last = -xs[xs.length - 1].a;
    const run = xs.filter(x => Math.abs(-x.a - last) <= Math.max(1, 0.25 * last));
    if (run.length < 2) continue;
    const gaps = run.slice(1).map((x, i) => days(run[i].d, x.d));
    const g = median(gaps);
    const period = g >= 26 && g <= 35 ? 'm' : g >= 84 && g <= 96 ? 'q' : g >= 350 && g <= 380 ? 'y' : null;
    if (!period) continue;
    const tol = period === 'm' ? 4 : period === 'q' ? 10 : 20;
    if (gaps.filter(x => Math.abs(x - g) <= tol).length < Math.max(1, Math.ceil(gaps.length * 0.75))) continue;
    // contracts charge the same amount (or two or three amounts after price changes); a place visited monthly varies
    const amts = run.map(x => -x.a), mean = sum(amts) / amts.length, sd = Math.sqrt(sum(amts.map(v => (v - mean) ** 2)) / amts.length);
    if (new Set(amts.map(v => v.toFixed(2))).size > 3 && sd / mean > 0.08) continue;
    // two payments only count when they are the same amount and recent: a new contract
    if (run.length === 2 && (Math.abs(amts[0] - amts[1]) > 0.03 * Math.max(...amts) || days(run[0].d, end) > 75)) continue;
    if (run.length > 3 && new Set(run.map(x => x.d.slice(0, 7))).size < run.length * 0.8) continue;   // several a month: a shop, not a contract
    const lastD = run[run.length - 1].d, active = days(lastD, end) <= g * 1.6;
    let rise = null;
    for (let i = run.length - 1; i > 0; i--) {
      const a = -run[i].a, b = -run[i - 1].a;
      if (Math.abs(a - b) < 0.005) continue;
      if (a > b * 1.03 && a - b >= 0.5 && days(run[i].d, end) <= 62) rise = {from: b, to: a, d: run[i].d};
      break;
    }
    const x = run[run.length - 1];
    out.push({m, who: shownName(x.who, x.what), cat: x.cat, period, amount: last, monthly: period === 'm' ? last : period === 'q' ? last / 3 : last / 12,
      n: run.length, first: run[0].d, last: lastD, active, isNew: active && run.length <= 3 && days(run[0].d, end) <= 75 && period === 'm', rise});
  }
  return out.sort((p, q) => q.monthly - p.monthly);
}

/* ---------- alerts for one month ----------
   Each: {type, cat, s (spent), ref, proj, impact (euros, for ranking), ...}. today: 'YYYY-MM-DD'. */
function alertsFor(S, I, ym, today, regs) {
  const A = [], f = I.fig[ym];
  if (!f) return A;
  const running = ym === ymOf(today) || (ym === I.last && !I.complete.has(ym));
  const asOf = running ? Math.min(+today.slice(8), dim(ym)) : dim(ym);
  for (const c of Object.keys(GROUP)) {
    if (!isSpend(c) || c === 'cash') continue;
    const s = f.out[c] || 0, u = usualOf(I, ym, g => g.out[c] || 0), b = S.budgets?.[c], ref = b > 0 ? b : u;
    if (ref == null || ref <= 0) continue;
    const share = running ? spreadOf(I, ym, c, asOf) : 1;
    const proj = running ? s + (u ?? ref) * (1 - share) : s;
    if (proj > ref * 1.15 && proj - ref >= 20 && (!running || s > (u ?? ref) * share)) {
      A.push({type: b > 0 ? 'budget' : 'over', cat: c, s, ref, proj, running, impact: proj - ref, over: s > ref});
    }
  }
  // single payments far above what this category usually costs
  const prev = S.tx.filter(x => x.a < 0 && x.cat && ymOf(x.d) < ym && ymOf(x.d) >= addM(ym, -12));
  for (const x of S.tx) {
    if (ymOf(x.d) !== ym || x.a > -100 || !x.cat || !isSpend(x.cat) || GROUP[x.cat] === 'fixed' || x.cat === 'cash') continue;
    const hist = prev.filter(p => p.cat === x.cat).map(p => -p.a);
    if (hist.length < 5) continue;
    const med = median(hist), p90 = [...hist].sort((p, q) => p - q)[Math.floor(hist.length * 0.9)];
    if (-x.a > Math.max(3 * med, 1.5 * p90)) {
      const o = A.find(a => (a.type === 'over' || a.type === 'budget') && a.cat === x.cat);
      if (o) { if (!o.big || -x.a > -o.big.a) o.big = x; }   // the overspend is mostly this one payment: say so there
      else A.push({type: 'big', cat: x.cat, x, med, impact: -x.a - med});
    }
  }
  for (const r of regs) {
    if (r.isNew && ymOf(r.first) >= addM(ym, -2) && r.first <= `${ym}-31`) A.push({type: 'newreg', cat: r.cat, r, impact: r.monthly * 12 / 4});
    if (r.rise && ymOf(r.rise.d) === ym) A.push({type: 'rise', cat: r.cat, r, impact: (r.rise.to - r.rise.from) * (r.period === 'm' ? 12 : r.period === 'q' ? 4 : 1)});
  }
  if (!running && f.rate != null && f.income > 0) {
    const ur = usualOf(I, ym, g => g.rate ?? 0), ul = usualOf(I, ym, g => g.left);
    if (ur != null && ul != null && f.rate < ur - 0.05 && f.left < ul - 50) A.push({type: 'kept', rate: f.rate, ref: ur, impact: (ur - f.rate) * f.income});
  }
  if (f.unsorted) A.push({type: 'unsorted', n: f.unsorted, impact: 0.5});
  return A.sort((p, q) => q.impact - p.impact);
}

/* ---------- tax, 2025 and 2026 rules ----------
   Same income tax, surcharge and trade tax as the risk check's after-tax card (template.html, checked there against
   published examples): § 32a EStG tariff with splitting, SolzG §§ 3, 4, GewStG §§ 7, 11 and § 35 EStG. Each year's
   payments get that year's rules; a year whose rules aren't in yet gets the nearest year's, and the page says so.
   2025: tariff and surcharge from the Steuerfortentwicklungsgesetz, commuting €0.30 for the first 20 km and €0.38 from
   the 21st, union fees inside the allowance. 2026: €0.38 from the first km and union fees on top of the allowance
   (Steueränderungsgesetz 2025). */
const RY = {
  2025: {gfb: 12096, z1: 17443, z2: 68480, z3: 277825, a1: 932.30, a2: 176.64, c2: 1015.13, c4: 10911.92, c5: 19246.67, soli: 19950, kmNear: 0.30, unionExtra: false},
  2026: {gfb: 12348, z1: 17799, z2: 69878, z3: 277825, a1: 914.51, a2: 173.10, c2: 1034.87, c4: 11135.63, c5: 19470.38, soli: 20350, kmNear: 0.38, unionExtra: true},
};
const RY_YEARS = Object.keys(RY).map(Number);
function rulesFor(y) {
  const k = Math.min(Math.max(+y || RY_YEARS[RY_YEARS.length - 1], RY_YEARS[0]), RY_YEARS[RY_YEARS.length - 1]);
  return {...RY[k], year: k, exact: k === +y};
}
function estBase(x, r = RY[2026]) {
  x = Math.floor(Math.max(0, x));
  const y = (x - r.gfb) / 1e4, z = (x - r.z1) / 1e4;
  return Math.floor(x <= r.gfb ? 0 : x <= r.z1 ? (r.a1 * y + 1400) * y : x <= r.z2 ? (r.a2 * z + 2397) * z + r.c2 : x <= r.z3 ? .42 * x - r.c4 : .45 * x - r.c5);
}
const estOf = (x, joint, r) => joint ? 2 * estBase(Math.floor(Math.max(0, x) / 2), r) : estBase(x, r);
const soliOf = (e, joint, r = RY[2026]) => { const f = (joint ? 2 : 1) * r.soli; return e <= f ? 0 : Math.min(.055 * e, .119 * (e - f)); };
function taxOnProfit(set, profit, r = RY[2026]) {
  const joint = !!set.joint, partner = joint ? Math.max(0, +set.partner || 0) : 0;
  const zve = Math.max(0, profit + partner - Math.max(0, +set.ded || 0)), est0 = estOf(zve, joint, r);
  let gew = 0, credit = 0;
  if (set.form === 'trade') {
    const base = Math.max(0, Math.floor(Math.max(0, profit) / 100) * 100 - 24500), mess = base * .035, pos = Math.max(0, profit);
    gew = mess * (+set.hebesatz || 410) / 100; credit = Math.min(4 * mess, gew, pos > 0 ? est0 * pos / (pos + partner) : 0);
  }
  const est = est0 - credit, soli = soliOf(est, joint, r);
  // the profit's own share of the household's tax, so a partner's income doesn't count against the business
  const alone = joint && partner ? (() => { const z0 = Math.max(0, partner - Math.max(0, +set.ded || 0)), e0 = estOf(z0, true, r); return e0 + soliOf(e0, true, r); })() : 0;
  return {zve, est0, credit, est, soli, gew, alone, total: est + soli + gew, own: est + soli + gew - alone};
}
const T26 = {allowance: 1230, km: 0.38, hoDay: 6, hoMax: 1260, phonePct: 0.2, phoneCap: 20, childPct: 0.8, childCap: 4800,
  hhPct: 0.2, hhCap: 4000, craftCap: 1200, miniCap: 510, mealsPct: 0.7, gwgGross: 952, vat: 0.19, kuPrev: 25000, kuCur: 100000};
// union fees count on top of the employee allowance from 2026 (§ 9a sentence 3 EStG, Steueränderungsgesetz 2025)
const UNION = /gewerkschaft|ver\.?di|\big (metall|bce|bau)\b|\bgew\b|\bdbb\b|marburger bund|\bngg\b/;
// § 35a EStG has three caps: tradespeople's labour (20% of up to €6,000), a mini-job in the household (20%, up to €510)
// and other household services (20%, up to €4,000). The payee's words tell which; anything else counts as a service
const CRAFT = /handwerk|schornsteinfeger|kaminkehrer|\belektro(?!nik)|sanitaer|installateur|heizungsbau|heizung|\bmaler|schreiner|tischler|dachdecker|schluesseldienst|rohrreinigung|\bfliesen|parkett|bodenleger|glaserei|zimmerei|klempner|spengler|schlosserei|reparatur|wartung|montage/;
const MINIJOB = /minijob|haushaltsscheck/;
// health and care insurance among the insurance payments: for the self-employed the biggest personal deduction
const HEALTH = /krankenkasse|krankenversicherung|pflegeversicherung|\baok\b|\bbarmer\b|techniker|\btk\b|\bdak\b|\bikk\b|\bhkk\b|\bbkk\b|knappschaft|\bsbk\b|viactiv|ottonova|kuenstlersozialkasse|\bksk\b|\bdkv\b|hallesche|(debeka|barmenia|signal iduna|allianz|central|continentale|hansemerkur|axa|gothaer|huk|r ?\+ ?v|universa|inter|nuernberger|muenchener verein|arag|wuerttembergische) ?(private )?kranken/;
// whole euros that add up to the rounded total (largest remainder), so a statement on the page adds up as shown
function fit(vals, total) {
  const fl = vals.map(v => Math.floor(v)), order = vals.map((v, i) => [v - fl[i], i]).sort((a, b) => b[0] - a[0]);
  let left = Math.round(total) - sum(fl);
  for (let k = 0; left > 0 && k < order.length; k++, left--) fl[order[k][1]]++;
  for (let k = order.length - 1; left < 0 && k >= 0; k--, left++) fl[order[k][1]]--;
  return fl;
}
function yearFig(I, y) {
  const ms = I.yms.filter(m => m.startsWith(y + '-')), out = {}, inc = {};
  let tax = 0, taxVat = 0;
  for (const m of ms) { const f = I.fig[m]; for (const c in f.out) out[c] = (out[c] || 0) + f.out[c]; for (const c in f.inc) inc[c] = (inc[c] || 0) + f.inc[c]; tax += f.tax; taxVat += f.taxVat; }
  return {ms, out, inc, tax, taxVat, months: ms.length};
}
function employeeTax(S, I, y) {
  const set = S.set || {}, Y = yearFig(I, y), r = rulesFor(y);
  const union = r.unionExtra ? Math.max(0, sumTx(S, y, x => x.cat === 'work' && UNION.test(prep(x)._tt))) : 0;
  const work = (Y.out.work || 0) - union;
  const phone = sum(Y.ms.map(m => Math.min(T26.phoneCap, T26.phonePct * Math.max(0, I.fig[m].out.telecom || 0))));
  const km = Math.max(0, +set.km || 0), cdays = Math.max(0, Math.min(366, +set.days || 0));
  const commute = (Math.min(km, 20) * r.kmNear + Math.max(0, km - 20) * T26.km) * cdays;
  const home = Math.min(T26.hoMax, Math.max(0, +set.hoDays || 0) * T26.hoDay);
  const wk = work + phone + commute + home, extra = Math.max(0, wk - T26.allowance) + union;
  const donations = Math.max(0, Y.out.donations || 0), kids = Math.max(1, +set.kids || 1);
  const childPaid = Math.max(0, sumTx(S, y, x => x.cat === 'childcare' && x.src !== 'manual'));
  const child = Math.min(T26.childPct * childPaid, T26.childCap * kids);
  const sa = donations + child;
  const hh = x => x.cat === 'household' && x.src !== 'manual';   // § 35a needs an invoice and a bank payment
  const miniPaid = Math.max(0, sumTx(S, y, x => hh(x) && MINIJOB.test(prep(x)._tt)));
  const craftPaid = Math.max(0, sumTx(S, y, x => hh(x) && !MINIJOB.test(x._tt) && CRAFT.test(x._tt)));
  const helpPaid = Math.max(0, sumTx(S, y, x => hh(x) && !MINIJOB.test(x._tt) && !CRAFT.test(x._tt)));
  const credit = Math.min(T26.hhPct * helpPaid, T26.hhCap) + Math.min(T26.hhPct * craftPaid, T26.craftCap) + Math.min(T26.hhPct * miniPaid, T26.miniCap);
  const hhPaid = helpPaid + craftPaid + miniPaid;
  let save = null;
  const zve = +set.zve || 0, joint = !!set.joint;
  if (zve > 0) { const e0 = estOf(zve, joint, r), e1 = estOf(Math.max(0, zve - extra - sa), joint, r); save = e0 + soliOf(e0, joint, r) - (e1 + soliOf(e1, joint, r)); }
  return {y, r, km, kmNear: r.kmNear, work, union, phone, commute, home, wk, extra, donations, childPaid, child, sa, hhPaid, helpPaid, craftPaid, miniPaid, credit, save, health: Math.max(0, Y.out.health || 0), insurance: Math.max(0, Y.out.insurance || 0), months: Y.months};
}
const sumTx = (S, y, f) => sum(S.tx.filter(x => x.d.startsWith(y + '-') && f(x)).map(x => -x.a));
function selfTax(S, I, y, today) {
  const set = S.set || {}, Y = yearFig(I, y), vat = !!set.vat, net = vat ? 1 / (1 + T26.vat) : 1;
  const inc = Y.inc.bizincome || 0;
  const c = k => Y.out[k] || 0;
  const costs = {goods: c('biz_goods'), equipment: c('biz_equipment'), premises: c('biz_premises'), travel: c('biz_travel'), meals: c('biz_meals'), other: c('biz_other')};
  const gross = sum(Object.values(costs));
  const ded = (gross - costs.meals * (1 - T26.mealsPct)) * net;
  const profit = inc * net - ded;
  // months so far: from the first month with data in this year to the running month (or December)
  const yms = Y.ms.filter(m => I.fig[m].n > 0);
  const n = yms.length ? mdiff(yms[0], y === today.slice(0, 4) ? ymOf(today) : `${y}-12`) + 1 : 0;
  const factor = n > 0 ? Math.max(1, 12 / Math.min(12, n)) : 1;
  const r = rulesFor(y), full = profit * factor, t = taxOnProfit(set, full, r);
  const fullIncNet = inc * net * factor;
  const share = fullIncNet > 0 ? Math.max(0, t.own) / fullIncNet : 0;
  const due = Math.max(0, t.own) * Math.min(1, n / 12);
  const paid = Y.tax - Y.taxVat;
  const vatDue = vat ? (inc - gross) * T26.vat / (1 + T26.vat) : 0;
  const big = S.tx.filter(x => x.d.startsWith(y + '-') && x.cat === 'biz_equipment' && -x.a > T26.gwgGross);
  const prevInc = (yearFig(I, String(+y - 1)).inc.bizincome || 0);
  // health and care insurance paid this year, for the whole year: the usual start for the personal deductions
  const health = Math.max(0, sumTx(S, y, x => x.cat === 'insurance' && HEALTH.test(prep(x)._tt))) * factor;
  return {y, r, inc, incNet: inc * net, costs, gross, ded, profit, n, full, t, share, due, paid, keep: Math.max(0, due - paid), vat, vatDue, vatPaid: Y.taxVat,
    big, kuWarn: !vat && (inc > T26.kuCur || prevInc > T26.kuPrev), prevInc, health};
}

/* ---------- prices: how the economy moves this household's costs ----------
   The last twelve complete months of spending, weighted by the latest yearly price changes in the site's data
   (docs/data.json): food prices for groceries, electricity and gas for energy, headline inflation for the rest. */
function prices(I, D) {
  if (!D || !D.current) return null;
  const c = D.current, ms = [...I.complete].sort().slice(-12);
  if (ms.length < 3) return null;
  const rate = k => k === 'groceries' ? c.food : k === 'energy' ? ((c.elec ?? c.energy) + (c.gas ?? c.energy)) / 2 : c.hicp;
  const w = {}; let tot = 0;
  for (const m of ms) for (const [k, v] of Object.entries(I.fig[m].out)) if (v > 0 && !['loans', 'cash', 'unsorted'].includes(k) && GROUP[k] !== 'business') { w[k] = (w[k] || 0) + v; tot += v; }
  if (tot <= 0 || [c.food, c.hicp].some(v => typeof v !== 'number')) return null;
  const parts = {groceries: 0, energy: 0, rest: 0};
  let p = 0;
  for (const [k, v] of Object.entries(w)) { p += v * rate(k); parts[k === 'groceries' || k === 'energy' ? k : 'rest'] += v; }
  const scale = 12 / ms.length;
  return {rate: p / tot, hicp: c.hicp, food: c.food, energy: rate('energy'), asOf: c.asOf, months: ms.length, extra: p / 100 * scale,
    shares: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v / tot])), spend: tot * scale};
}

/* ---------- the optional link to the risk check ----------
   Only when the visitor turns it on (freelancers and sole traders): the last twelve complete months as yearly totals
   in this browser's storage, under the risk check's own field names. Single payments never leave the tracker. */
function linkTotals(S, I) {
  const ms = [...I.complete].sort().slice(-12);
  if (!ms.length) return null;
  const tot = {}; let inc = 0; const lefts = [];
  for (const m of ms) { const f = I.fig[m]; inc += f.inc.bizincome || 0; for (const [k, v] of Object.entries(f.out)) tot[k] = (tot[k] || 0) + v; lefts.push(f.left); }
  const net = S.set?.vat ? 1 / (1 + T26.vat) : 1, sc = 12 / ms.length, g = k => (tot[k] || 0) * net * sc;
  const rev = inc * net * sc, costs = g('biz_goods') + g('biz_equipment') + g('biz_premises') + g('biz_travel') + g('biz_meals') + g('biz_other');
  const lastBal = [...S.tx].filter(x => typeof x.bal === 'number').sort((p, q) => p.d < q.d ? 1 : -1)[0];
  return {v: 1, source: 'tracker', at: new Date().toISOString(), from: ms[0], to: ms[ms.length - 1], months: ms.length, form: S.profile === 'trade' ? 'trade' : 'free',
    rev: Math.round(rev), food: Math.round(g('biz_goods')), rent: Math.round(g('biz_premises')), fuel: Math.round(g('biz_travel')), ebit: Math.round(rev - costs),
    cash: lastBal ? Math.round(lastBal.bal) : null, surplus: Math.round(median(lefts))};
}

return {fold, tokens, merchantOf, payeeOf, shownName, CATS, GROUP, SELF_ONLY, INCOME, SPEND_GROUPS, isSpend, catsFor, RULES, RULE_WORDS, ruleCat, prep, strip,
  MODEL, newModel, learn, guess, memoryOf, memPick, sortAll, predictOne, decode, splitCSV, sniff, mapHeader, hasCols, readRows, toNum,
  parseDate, parseBank, keyOf, withIds, ymOf, dim, addM, mdiff, days, shiftDate, median, monthFig, index, usualOf, spreadOf, regulars, alertsFor,
  RY, rulesFor, estBase, estOf, soliOf, taxOnProfit, T26, UNION, CRAFT, HEALTH, fit, yearFig, employeeTax, selfTax, prices, linkTotals};
})();

if (typeof window === 'undefined' || !window.TR) { if (typeof module !== 'undefined') module.exports = CORE; return; }

/* ====================================================================================================================
   The page
   ==================================================================================================================== */
const P = window.TR, KEY = 'mrm-tracker', LINK = 'mrm-link', BACK = 'mrm-link-back';
const t = (k, ...a) => { const v = P.text[k]; return v == null ? k : String(v).replace(/\{(\d)\}/g, (m, i) => a[i] ?? ''); };
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');

/* numbers and dates in the page language */
const NF = {};
const nf = o => NF[JSON.stringify(o)] ??= new Intl.NumberFormat(P.locale, o);
const minus = s => s.replace(/-/g, '−');
const eur = (x, d = 0) => minus(nf({style: 'currency', currency: 'EUR', currencyDisplay: 'narrowSymbol', minimumFractionDigits: d, maximumFractionDigits: d}).format(d ? x : Math.round(x) || 0));
const eur2 = x => eur(x, 2);
const seur2 = x => minus(nf({style: 'currency', currency: 'EUR', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero'}).format(x));
const num = (x, d = 0) => minus(nf({minimumFractionDigits: d, maximumFractionDigits: d}).format(d ? x : Math.round(x) || 0));
const pct = (x, d = 0) => minus(nf({style: 'percent', minimumFractionDigits: d, maximumFractionDigits: d}).format(x));
const spct = (x, d = 1) => minus(nf({style: 'percent', minimumFractionDigits: d, maximumFractionDigits: d, signDisplay: 'exceptZero'}).format(x));
const utc = d => new Date(d + (d.length === 7 ? '-01' : '') + 'T00:00:00Z');
const monthName = ym => utc(ym).toLocaleDateString(P.locale, {month: 'long', year: 'numeric', timeZone: 'UTC'});
const monthShort = ym => utc(ym).toLocaleDateString(P.locale, {month: 'short', timeZone: 'UTC'});
const dateStr = (d, y) => utc(d).toLocaleDateString(P.locale, {day: 'numeric', month: 'short', ...(y ? {year: 'numeric'} : {}), timeZone: 'UTC'});
const todayIso = () => { if (window.TR_TODAY) return window.TR_TODAY; const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const catName = c => t('c_' + (c || 'unsorted'));
const SELF = () => S.profile !== 'employee';
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* anonymous use count, the same rule as the site's page view (base.html): live site only, never with Do Not Track */
const counted = new Set();
function count(event) {
  try {
    if (!P.count || counted.has(event)) return; counted.add(event);
    if (location.hostname !== 'eidenwilson.github.io' && !window.MRM_COUNT_ANYWHERE) return;
    if (!navigator.sendBeacon || navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.globalPrivacyControl === true) return;
    navigator.sendBeacon(P.count + '/hit', JSON.stringify({page: 'tracker', event, lang: P.lang}));
  } catch (e) {}
}

/* ---------- storage: only once something was imported or added ---------- */
const fresh = () => ({v: 1, profile: 'employee', tx: [], budgets: {}, set: {}, force: [], imports: [], link: false});
function load() { try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.v === 1 && Array.isArray(s.tx)) return {...fresh(), ...s}; } catch (e) {} return null; }
let storeOk = true;
function save() {
  if (!S) return;
  try { localStorage.setItem(KEY, JSON.stringify({...S, tx: S.tx.map(CORE.strip)})); storeOk = true; }
  catch (e) { if (storeOk) say(t('errStore'), true); storeOk = false; }
  writeLink();
}
let S = load(), I = null, REGS = [], DATA = null, UNDO = null, SORT = null;
const VIEW = {tab: 'month', ym: null, year: null, tyear: null, filter: 'all', q: ''};

function refresh() {
  SORT = {M: CORE.sortAll(S), mem: CORE.memoryOf(S)};
  I = CORE.index(S, todayIso());
  REGS = CORE.regulars(S, I.lastDate || todayIso());
  if (!VIEW.ym || !I.fig[VIEW.ym]) VIEW.ym = I.last;
  if (!VIEW.year || !I.yms.some(m => m.startsWith(VIEW.year))) VIEW.year = I.last && I.last.slice(0, 4);
  if (!VIEW.tyear || !I.yms.some(m => m.startsWith(VIEW.tyear))) VIEW.tyear = VIEW.year;
  save();
  render();
}

/* ---------- messages ---------- */
function say(msg, err, el = 'status') { const e = $(el); e.innerHTML = msg; e.classList.toggle('err', !!err); }
const skippedText = k => [k.pending ? t('skipPending', k.pending) : '', k.currency ? t('skipCurrency', k.currency) : ''].filter(Boolean).join(' ');

/* ---------- reading files ---------- */
async function readFiles(files) {
  for (const f of files) {
    if (f.size > 10e6) { say(t('errBig'), true); continue; }
    let text;
    try { text = CORE.decode(await f.arrayBuffer()); } catch (e) { say(t('errRead'), true); continue; }
    if (/^\s*\{/.test(text)) { restore(text); continue; }
    const r = CORE.parseBank(text);
    if (r.error) { showMapper(r, f.name); continue; }
    if (S && S.example) S = null;   // the visitor's own export replaces the example
    addTx(r.tx, f.name, r.skipped);
  }
}
function addTx(list, label, skipped = {}, opts = {}) {
  if (!list.length) { say(t('errEmpty'), true); return 0; }
  S ||= fresh();
  CORE.withIds(list);
  const have = new Set(S.tx.map(x => x.id)), add = list.filter(x => !have.has(x.id));
  for (const x of add) { x.src = opts.src || 'bank'; S.tx.push(x); }
  const ds = list.map(x => x.d).sort();
  S.imports.push({at: todayIso(), file: String(label).slice(0, 80), n: add.length, from: ds[0], to: ds[ds.length - 1]});
  VIEW.ym = CORE.ymOf(ds[ds.length - 1]);
  if (!opts.quiet) say([t('imported', num(add.length), esc(label)), list.length > add.length ? t('importedDup', num(list.length - add.length)) : '', skippedText(skipped)].filter(Boolean).join(' '));
  if (!opts.quiet) count('import');   // a bank export, not the example
  refresh();
  return add.length;
}
async function loadExample(kind) {
  say(t('loading'));
  let text;
  try { const r = await fetch(P.root + 'tracker/example-' + kind + '.csv'); if (!r.ok) throw new Error(r.status); text = CORE.decode(await r.arrayBuffer()); }
  catch (e) { say(t('errExample'), true); return; }
  const r = CORE.parseBank(text), n = CORE.mdiff(P.exampleEnd, CORE.ymOf(todayIso())), today = todayIso();
  const list = r.tx.map(x => ({...x, d: CORE.shiftDate(x.d, n)})).filter(x => x.d <= today);   // the example always ends this month
  S = fresh(); S.example = kind; S.profile = kind; S.set = {...(P.exampleSet[kind] || {})};
  VIEW.ym = null; VIEW.year = null; VIEW.tyear = null;
  addTx(list, t('exampleName_' + kind), r.skipped, {quiet: true});
  // the choices a visitor would have made over the year: the first payment of each payee no rule knows
  const fix = P.exampleFix[kind] || {}, done = new Set();
  for (const x of [...S.tx].sort((p, q) => p.d < q.d ? -1 : 1)) if (fix[x.m] && x.cat !== fix[x.m] && !done.has(x.m)) { x.was = x.how ? x.cat : null; x.cat = fix[x.m]; x.how = 'user'; done.add(x.m); }
  refresh();
  say(t('exampleLoaded', num(S.tx.length), num(done.size)));
}

/* when the columns can't be found: name them */
let MAP = null;
function showMapper(r, label) {
  MAP = {r, label};
  const rows = r.rows.filter(x => x.length > 1).slice(0, 20);
  if (!rows.length) { say(t('errCols'), true); return; }
  say(t('errColsMap'), true);
  $('mapper').hidden = false;
  $('mapHead').innerHTML = rows.map((row, i) => `<option value="${r.rows.indexOf(row)}">${esc(t('mapRow', i + 1))}: ${esc(row.filter(Boolean).slice(0, 4).join(' | ').slice(0, 70))}</option>`).join('');
  mapCols();
}
function mapCols() {
  const row = MAP.r.rows[+$('mapHead').value] || [], c = CORE.mapHeader(row);
  const opts = sel => `<option value="">${t('mapNone')}</option>` + row.map((h, i) => `<option value="${i}"${sel === i ? ' selected' : ''}>${esc(h || t('mapCol', i + 1))}</option>`).join('');
  [['mapDate', c.date ?? c.vdate], ['mapAmount', c.amount], ['mapWho', c.who ?? c.payee], ['mapWhat', c.what]].forEach(([id, v]) => { $(id).innerHTML = opts(v); });
}
function applyMapper(e) {
  e.preventDefault();
  const v = id => $(id).value === '' ? null : +$(id).value, cols = {date: v('mapDate'), amount: v('mapAmount'), who: v('mapWho'), what: v('mapWhat')};
  if (cols.date == null || cols.amount == null) { say(t('errMapNeed'), true); return; }
  const res = CORE.readRows(MAP.r.rows, MAP.r.delim, cols, +$('mapHead').value);
  $('mapper').hidden = true;
  if (S && S.example) S = null;
  addTx(res.tx, MAP.label, res.skipped);
}

/* ---------- adding a payment by hand (cash) ---------- */
function quickSuggest() {
  const what = $('qWhat').value.trim(), hint = $('qHint');
  if (!what || !S || $('qCat').value !== 'auto') { hint.textContent = ''; return; }
  const dir = +document.querySelector('input[name=qDir]:checked').value;
  const x = {d: $('qDate').value || todayIso(), a: dir * (Math.abs(CORE.toNum($('qAmount').value, P.lang === 'de' ? ';' : ',')) || 10), who: what, what: '', kind: '', src: 'manual'};
  const g = CORE.predictOne(x, S, SORT.mem, SORT.M);
  hint.textContent = g.cat ? t('qWill', catName(g.cat)) : t('qWillNot');
}
function quickAdd(e) {
  e.preventDefault();
  const amt = CORE.toNum($('qAmount').value, P.lang === 'de' ? ';' : ',');
  if (!amt) { say(t('errAmount'), true); $('qAmount').focus(); return; }
  const dir = +document.querySelector('input[name=qDir]:checked').value, cat = $('qCat').value;
  const x = {id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), d: $('qDate').value || todayIso(), a: Math.round(dir * Math.abs(amt) * 100) / 100,
    who: $('qWhat').value.trim().slice(0, 80) || t('qCash'), what: '', kind: t('manualKind'), src: 'manual'};
  if (cat !== 'auto') { x.cat = cat; x.how = 'user'; }
  S ||= fresh();   // with the example loaded, a payment added by hand joins the example
  S.tx.push(x);
  VIEW.ym = CORE.ymOf(x.d);
  refresh();
  say(t('added', esc(x.who), eur2(Math.abs(x.a)), catName(S.tx.find(y => y.id === x.id).cat)));
  $('qAmount').value = ''; $('qWhat').value = ''; $('qCat').value = 'auto'; $('qHint').textContent = '';
  $('qAmount').focus();
}

/* ---------- category picker ---------- */
function catOptions(sel, withAuto) {
  const used = new Set(S ? S.tx.map(x => x.cat).filter(Boolean) : []);
  const groups = ['income', 'fixed', 'living', 'business', 'saving', 'tax', 'neutral'];
  let h = withAuto ? `<option value="auto"${sel === 'auto' ? ' selected' : ''}>${t('qAuto')}</option>` : `<option value=""${!sel ? ' selected' : ''}>${t('c_unsorted')}</option>`;
  for (const g of groups) {
    const cs = CORE.CATS.filter(c => c[1] === g && (!(S && S.profile === 'employee') || !c[2] || used.has(c[0])));
    if (cs.length) h += `<optgroup label="${esc(t('g_' + g))}">` + cs.map(c => `<option value="${c[0]}"${c[0] === sel ? ' selected' : ''}>${esc(catName(c[0]))}</option>`).join('') + '</optgroup>';
  }
  return h;
}

/* ---------- rendering ---------- */
const TABS = ['month', 'pay', 'year', 'tax', 'data'];
function render() {
  const has = !!(S && S.tx.length);
  $('app').hidden = !has;
  $('examples').hidden = has && !S.example;
  $('qCat').innerHTML = catOptions($('qCat').value || 'auto', true);
  $('qWho').innerHTML = has ? topPayees().map(w => `<option value="${esc(w)}">`).join('') : '';
  if (!has) return;
  $('cover').innerHTML = coverText();
  $('profile').value = S.profile;
  TABS.forEach(k => { const b = $('tab-' + k), on = k === VIEW.tab; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; $('p-' + k).hidden = !on; });
  ({month: renderMonth, pay: renderPay, year: renderYear, tax: renderTax, data: renderData})[VIEW.tab]();
}
function coverText() {
  const ex = S.example ? `<b>${t('exampleBadge')}</b> ` : '';
  return ex + t('cover', num(S.tx.length), monthName(I.first), monthName(I.last));
}
function topPayees() {
  const c = {}; for (const x of S.tx) if (x.who && x.a < 0) c[x.who] = (c[x.who] || 0) + 1;
  return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 60).map(e => e[0]);
}
function setTab(k, focus) {
  VIEW.tab = k;
  try { history.replaceState(null, '', '#' + k); } catch (e) {}
  render();
  if (focus) $('tab-' + k).focus();
}
const running = ym => ym === CORE.ymOf(todayIso()) || (ym === I.last && !I.complete.has(ym));
const usual = (ym, f) => CORE.usualOf(I, ym, f);
const tr = (cells, cls) => `<tr${cls ? ` class="${cls}"` : ''}>${cells}</tr>`;

function renderMonth() {
  const ym = VIEW.ym, f = I.fig[ym], run = running(ym), today = todayIso();
  $('mTitle').textContent = monthName(ym);
  $('mPrev').disabled = ym <= I.first; $('mNext').disabled = ym >= I.last;
  const day = Math.min(+today.slice(8), CORE.dim(ym));
  $('mNote').textContent = run ? t('mRunning', num(ym === CORE.ymOf(today) ? day : +I.lastDate.slice(8)), num(CORE.dim(ym))) : I.complete.has(ym) ? '' : t('mPartial');
  const uInc = usual(ym, g => g.income), uSpend = usual(ym, g => g.spend), uLeft = usual(ym, g => g.left), uRate = usual(ym, g => g.rate ?? 0);
  const fig = (k, v, s, cls) => `<div><div class="k">${k}</div><div class="v${cls ? ' ' + cls : ''}">${v}</div><span class="s">${s}</span></div>`;
  $('mFigs').innerHTML = fig(t('fIncome'), eur(f.income), uInc != null ? t('usualX', eur(uInc)) : t('noUsual')) +
    fig(t('fSpend'), eur(f.spend), [run ? t('soFar') : '', uSpend != null ? t('usualX', eur(uSpend)) : ''].filter(Boolean).join(', ')) +
    fig(t('fLeft'), eur(f.left), f.sav > 0 ? t('toSavings', eur(f.sav)) : t('fLeftSub'), f.left < 0 ? 'neg' : '') +
    fig(t('fRate'), f.rate != null ? pct(f.rate) : '–', uRate != null ? t('usualX', pct(uRate)) : t('fRateSub'), f.rate != null && f.rate < 0 ? 'neg' : '');
  // the month as a statement: income, minus each kind of cost, what is left
  const U = k => usual(ym, g => g[k]);
  const row = (label, v, u, cls) => tr(`<th scope="row">${label}</th><td>${num(v)}</td><td class="u">${u == null ? '–' : num(u)}</td>`, cls);
  const lines = [row(t('fIncome'), f.income, uInc, 'start')];
  for (const [k, g] of [['fixed', 'fixed'], ['living', 'living'], ['business', 'business']]) if (f[k] || (k === 'business' && SELF())) lines.push(row(t('g_' + g), -f[k], U(k) == null ? null : -U(k), f[k] > 0 ? 'neg' : ''));
  if (f.tax) lines.push(row(t('g_tax'), -f.tax, U('tax') == null ? null : -U('tax'), f.tax > 0 ? 'neg' : ''));
  lines.push(row(t('fLeft'), f.left, uLeft, 'sum'));
  $('mLedger').innerHTML = `<thead><tr><td></td><th scope="col">${t('thisMonth')}</th><th scope="col">${t('usualCol')}</th></tr></thead><tbody>${lines.join('')}</tbody>`;
  // advice
  const A = CORE.alertsFor(S, I, ym, run && ym !== CORE.ymOf(today) ? I.lastDate : today, REGS);
  $('mAdvice').innerHTML = A.length ? A.slice(0, 7).map(adviceLine).join('') : `<li>${t('aNone')}</li>`;
  const overCats = new Set(A.filter(a => a.type === 'over' || a.type === 'budget').map(a => a.cat));
  // categories
  const cats = Object.keys(CORE.GROUP).filter(c => CORE.isSpend(c));
  if (f.out.unsorted) cats.push('unsorted');
  const rows = cats.map(c => ({c, s: f.out[c] || 0, u: c === 'unsorted' ? null : usual(ym, g => g.out[c] || 0), b: S.budgets[c]}))
    .filter(r => r.s || r.u || r.b).sort((p, q) => ['fixed', 'living', 'business'].indexOf(CORE.GROUP[p.c]) - ['fixed', 'living', 'business'].indexOf(CORE.GROUP[q.c]) || q.s - p.s);
  const mx = Math.max(1, ...rows.map(r => Math.max(r.s, r.u || 0, r.b || 0)));
  $('mCats').innerHTML = `<thead><tr><th scope="col">${t('catCol')}</th><th scope="col" class="n">${t('thisMonth')}</th><th scope="col" class="n">${t('usualCol')}</th><th scope="col" class="n">${t('budgetCol')}</th><th scope="col" class="barc"><span class="sr">${t('barCol')}</span></th></tr></thead><tbody>` +
    rows.map(r => { const ref = r.b > 0 ? r.b : r.u, over = overCats.has(r.c);
      return `<tr${over ? ' class="over"' : ''}><th scope="row">${esc(catName(r.c))}${over ? ` <span class="flag">${t('flagOver')}</span>` : ''}</th><td class="n">${num(r.s)}</td><td class="n u">${r.u == null ? '–' : num(r.u)}</td>` +
        `<td class="n">${r.c === 'unsorted' ? '' : `<input class="bud" inputmode="numeric" data-b="${r.c}" value="${r.b ? num(r.b) : ''}" placeholder="–" aria-label="${esc(t('budgetFor', catName(r.c)))}">`}</td>` +
        `<td class="barc"><span class="trk"><i style="width:${Math.max(0, Math.min(100, r.s / mx * 100)).toFixed(1)}%"></i>${ref ? `<b style="left:${Math.min(100, ref / mx * 100).toFixed(1)}%"></b>` : ''}</span></td></tr>`; }).join('') + '</tbody>';
  // regular payments
  const act = REGS.filter(r => r.active), subs = act.filter(r => r.cat === 'subscriptions');
  $('mRegSum').textContent = act.length ? t('regSum', eur(act.reduce((s, r) => s + r.monthly, 0)), num(act.length), eur(subs.reduce((s, r) => s + r.monthly, 0)), num(subs.length)) : t('regNone');
  $('mRegs').innerHTML = act.length ? `<thead><tr><th scope="col">${t('regWho')}</th><th scope="col">${t('catCol')}</th><th scope="col">${t('regEvery')}</th><th scope="col" class="n">${t('regAmount')}</th><th scope="col" class="n">${t('regMonthly')}</th></tr></thead><tbody>` +
    act.map(r => `<tr><td>${esc(r.who)}${r.isNew ? ` <span class="flag">${t('flagNew')}</span>` : ''}${r.rise ? ` <span class="flag">${t('flagRise')}</span>` : ''}<small>${t('regSince', dateStr(r.first, true))}</small></td><td>${esc(catName(r.cat))}</td><td>${t('per_' + r.period)}</td><td class="n">${eur2(r.amount)}</td><td class="n">${eur2(r.monthly)}</td></tr>`).join('') + '</tbody>' : '';
}
function adviceLine(a) {
  const hl = s => `<span class="hl nw">${s}</span>`, c = a.cat ? esc(catName(a.cat)) : '', ym = VIEW.ym;
  let s;
  if (a.type === 'over') s = a.running && a.proj - a.s >= 1 ? t('aOverRun', c, eur(a.s), eur(a.ref), hl(eur(a.proj))) : t('aOver', c, hl(eur(a.s)), monthName(ym), eur(a.ref));
  else if (a.type === 'budget') s = a.running && a.proj - a.s >= 1 ? t('aBudgetRun', c, eur(a.s), eur(a.ref), hl(eur(a.proj))) : t('aBudget', c, hl(eur(a.s)), eur(a.ref));
  else if (a.type === 'big') s = t('aBig', esc(CORE.shownName(a.x.who, a.x.what)), hl(eur2(-a.x.a)), dateStr(a.x.d), c, eur(a.med));
  else if (a.type === 'newreg') s = t('aNew', esc(a.r.who), hl(eur2(a.r.amount)), dateStr(a.r.first), num(a.r.n));
  else if (a.type === 'rise') s = t('aRise', esc(a.r.who), eur2(a.r.rise.from), hl(eur2(a.r.rise.to)), t('per_' + a.r.period), eur(a.impact));
  else if (a.type === 'kept') s = t('aKept', hl(pct(a.rate)), monthName(ym), pct(a.ref));
  else if (a.type === 'unsorted') s = t('aUnsorted', num(a.n)) + ` <button type="button" class="linkbtn" data-go="unsorted">${t('aUnsortedGo')}</button>`;
  if (a.big && (a.type === 'over' || a.type === 'budget')) s += ' ' + t('aMostly', esc(CORE.shownName(a.big.who, a.big.what)), eur2(-a.big.a), dateStr(a.big.d));
  return `<li class="a-${a.type}">${s}</li>`;
}

function renderPay() {
  const q = VIEW.q.trim(), fq = CORE.fold(q);
  $('pTitle').textContent = q ? t('pSearch', q) : monthName(VIEW.ym);
  $('pPrev').disabled = !!q || VIEW.ym <= I.first; $('pNext').disabled = !!q || VIEW.ym >= I.last;
  let list = q ? S.tx.filter(x => (x._at + ' ' + CORE.fold(catName(x.cat)) + ' ' + x.d + ' ' + Math.abs(x.a).toFixed(2)).includes(fq)) : S.tx.filter(x => x.d.startsWith(VIEW.ym));
  const n = {all: list.length, unsorted: list.filter(x => !x.cat).length, user: list.filter(x => x.how === 'user').length};
  if (VIEW.filter === 'unsorted') list = list.filter(x => !x.cat); else if (VIEW.filter === 'user') list = list.filter(x => x.how === 'user');
  list = [...list].sort((p, q2) => p.d < q2.d ? 1 : p.d > q2.d ? -1 : 0).slice(0, 400);
  $('pFilter').innerHTML = ['all', 'unsorted', 'user'].map(k => `<button type="button" class="tab" data-f="${k}" aria-pressed="${VIEW.filter === k}">${t('f_' + k)} <span class="cnt">${num(n[k])}</span></button>`).join('');
  const how = x => x.how === 'user' ? t('h_user') : x.how === 'memory' ? t('h_memory') : x.how === 'rule' ? t('h_rule') : x.how === 'model' ? t('h_model', pct(x.p)) : '';
  $('pTable').innerHTML = list.length ? `<thead><tr><th scope="col">${t('colDate')}</th><th scope="col">${t('colWho')}</th><th scope="col" class="n">${t('colAmount')}</th><th scope="col">${t('catCol')}</th><th scope="col"><span class="sr">${t('colDel')}</span></th></tr></thead><tbody>` +
    list.map(x => `<tr data-id="${esc(x.id)}"${!x.cat ? ' class="uns"' : ''}><td class="nw">${dateStr(x.d, !!q)}</td><td><b>${esc(x.who || x.kind || '–')}</b><small>${esc([x.what, x.src === 'manual' ? t('manualKind') : ''].filter(Boolean).join(' · ').slice(0, 140))}</small></td>` +
      `<td class="n nw${x.a > 0 ? ' in' : ''}">${seur2(x.a)}</td><td><select class="catsel" aria-label="${esc(t('catFor', x.who || x.kind, eur2(Math.abs(x.a)), dateStr(x.d)))}">${catOptions(x.cat)}</select><small class="how">${how(x)}</small></td>` +
      `<td>${x.src === 'manual' ? `<button type="button" class="linkbtn del" aria-label="${esc(t('delFor', x.who))}">${t('del')}</button>` : ''}</td></tr>`).join('') + '</tbody>'
    : `<tbody><tr><td>${t(VIEW.filter === 'unsorted' ? 'pNoneUnsorted' : 'pNone')}</td></tr></tbody>`;
}
function setCat(id, cat) {
  const x = S.tx.find(y => y.id === id);
  if (!x) return;
  UNDO = {snap: S.tx.map(y => [y.id, y.cat, y.how, y.p, y.was]), force: [...(S.force || [])]};
  const before = new Map(S.tx.map(y => [y.id, y.cat]));
  if (x.how !== 'user' && x.was === undefined) x.was = x.how ? x.cat : null;   // what the tracker had chosen, for the Your data tab
  x.cat = cat || null; x.how = cat ? 'user' : null;
  CORE.sortAll(S);
  const followed = S.tx.filter(y => y.id !== x.id && y.m === x.m && y.how === 'memory' && before.get(y.id) !== y.cat).length;
  const ruled = cat ? S.tx.filter(y => y.id !== x.id && y.m === x.m && y.how === 'rule' && y.cat !== cat).length : 0;
  refresh();
  let msg = cat ? t('setOne', esc(x.who || x.kind), catName(cat)) : t('setNone', esc(x.who || x.kind));
  if (followed) msg += ' ' + t('setFollowed', num(followed));
  msg += ` <button type="button" class="linkbtn" id="undoBtn">${t('undo')}</button>`;
  if (ruled) msg += ` <button type="button" class="linkbtn" id="allBtn" data-m="${esc(x.m)}">${t('setAll', num(ruled), esc(x.who || x.m), catName(cat))}</button>`;
  say(msg, false, 'pStatus');
}
function undo() {
  if (!UNDO) return;
  const m = new Map(UNDO.snap.map(r => [r[0], r]));
  for (const x of S.tx) { const r = m.get(x.id); if (r) { x.cat = r[1]; x.how = r[2]; x.p = r[3]; if (r[4] === undefined) delete x.was; else x.was = r[4]; } }
  S.force = UNDO.force; UNDO = null;
  refresh();
  say(t('undone'), false, 'pStatus');
}

/* ---------- the year ---------- */
function yearsOf() { return [...new Set(I.yms.map(m => m.slice(0, 4)))]; }
function renderYear() {
  const y = VIEW.year, ms = []; for (let k = 1; k <= 12; k++) ms.push(`${y}-${pad(k)}`);
  $('yTabs').innerHTML = yearsOf().map(v => `<button type="button" class="tab" data-y="${v}" aria-pressed="${v === y}">${v}</button>`).join('');
  const F = ms.map(m => I.fig[m]).filter(Boolean), tot = k => F.reduce((s, f) => s + (f[k] || 0), 0);
  const inc = tot('income'), sp = tot('spend'), tx = tot('tax'), left = inc - sp - tx;
  $('yTitle').textContent = t('yTitle', y);
  const fig = (k, v, s, cls) => `<div><div class="k">${k}</div><div class="v${cls ? ' ' + cls : ''}">${v}</div><span class="s">${s}</span></div>`;
  $('yFigs').innerHTML = fig(t('fIncome'), eur(inc), t('yMonths', num(F.length))) + fig(t('fSpend'), eur(sp), t('yAvg', eur(sp / Math.max(1, F.length)))) +
    fig(t('fLeft'), eur(left), tot('sav') > 0 ? t('toSavings', eur(tot('sav'))) : t('fLeftSub'), left < 0 ? 'neg' : '') + fig(t('fRate'), inc > 0 ? pct(left / inc) : '–', t('fRateSub'));
  $('yChart').innerHTML = yearChart(ms);
  const biz = SELF() || tot('business');
  const head = [t('colMonth'), t('fIncome'), t('g_fixed'), t('g_living'), ...(biz ? [t('g_business')] : []), t('g_tax'), t('fLeft'), t('fRate')];
  const cells = f => [num(f.income), num(f.fixed), num(f.living), ...(biz ? [num(f.business)] : []), num(f.tax), `<span class="${f.left < 0 ? 'neg' : ''}">${num(f.left)}</span>`, f.rate != null ? pct(f.rate) : '–'];
  $('yTable').innerHTML = `<thead><tr>${head.map((h, i) => `<th scope="col"${i ? ' class="n"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>` +
    ms.filter(m => I.fig[m]).map(m => `<tr><th scope="row">${monthName(m)}${running(m) ? ` <small>${t('soFar')}</small>` : ''}</th>${cells(I.fig[m]).map(c => `<td class="n">${c}</td>`).join('')}</tr>`).join('') + '</tbody>' +
    `<tfoot><tr><td>${t('total')}</td>${cells({income: inc, fixed: tot('fixed'), living: tot('living'), business: tot('business'), tax: tx, left, rate: inc > 0 ? left / inc : null}).map(c => `<td class="n">${c}</td>`).join('')}</tr></tfoot>`;
  const byC = {}; for (const f of F) for (const [c, v] of Object.entries(f.out)) byC[c] = (byC[c] || 0) + v;
  const ranked = Object.entries(byC).filter(e => e[1] > 0.5).sort((a, b) => b[1] - a[1]).slice(0, 14);
  $('yCats').innerHTML = ranked.length ? ranked.map(([c, v]) => `<li><span>${esc(catName(c))}</span><i style="width:${Math.max(2, v / ranked[0][1] * 100).toFixed(1)}%"></i><b>${num(v)}</b></li>`).join('') : `<li>${t('pNone')}</li>`;
  const pr = CORE.prices(I, DATA);
  $('yPrices').innerHTML = pr ? `<p>${t('prRate', `<span class="hl nw">${spct(pr.rate / 100)}</span>`, spct(pr.hicp / 100), monthName(pr.asOf))}</p>` +
    `<table class="ledger small-ledger"><tbody>${[['groceries', pr.food], ['energy', pr.energy], ['rest', pr.hicp]].map(([k, r]) => tr(`<th scope="row">${t('pr_' + k)} <small>${pct(pr.shares[k])}</small></th><td>${spct(r / 100)}</td>`)).join('')}</tbody></table>` +
    `<p class="small">${t('prExtra', `<b class="nw">${eur(pr.extra)}</b>`, eur(pr.spend))}</p>` : `<p class="small">${DATA ? t('prNeed') : t('prNoData')}</p>`;
}
function yearChart(ms) {
  const F = ms.map(m => I.fig[m] || null), mx = Math.max(1, ...F.filter(Boolean).map(f => Math.max(f.income, f.spend + f.tax)));
  const W = 720, H = 220, L = 52, B = 26, T = 10, bw = (W - L - 8) / 12;
  const step = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000].find(s => mx / s <= 5) || 100000;
  const yv = v => H - B - (v / (Math.ceil(mx / step) * step)) * (H - B - T);
  let g = '';
  for (let v = 0; v <= Math.ceil(mx / step) * step + 1e-6; v += step) g += `<line x1="${L}" x2="${W - 4}" y1="${yv(v).toFixed(1)}" y2="${yv(v).toFixed(1)}" class="grid"/><text x="${L - 6}" y="${(yv(v) + 4).toFixed(1)}" text-anchor="end">${num(v)}</text>`;
  F.forEach((f, i) => {
    const x = L + 4 + i * bw;
    g += `<text x="${(x + bw / 2 - 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(monthShort(ms[i]))}</text>`;
    if (!f) return;
    const w = bw / 2 - 4, out = f.spend + f.tax;
    g += `<rect class="inc" x="${(x + 1).toFixed(1)}" y="${yv(f.income).toFixed(1)}" width="${w.toFixed(1)}" height="${(yv(0) - yv(f.income)).toFixed(1)}"><title>${esc(monthName(ms[i]))}: ${esc(t('fIncome'))} ${esc(eur(f.income))}</title></rect>`;
    g += `<rect class="out${f.left < 0 ? ' neg' : ''}" x="${(x + w + 3).toFixed(1)}" y="${yv(out).toFixed(1)}" width="${w.toFixed(1)}" height="${(yv(0) - yv(out)).toFixed(1)}"><title>${esc(monthName(ms[i]))}: ${esc(t('chartOut'))} ${esc(eur(out))}</title></rect>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t('chartLabel', VIEW.year))}">${g}</svg><figcaption><span class="key inc"></span>${t('fIncome')} <span class="key out"></span>${t('chartOut')}</figcaption>`;
}

/* ---------- tax ---------- */
function renderTax() {
  const y = VIEW.tyear || VIEW.year, set = S.set || (S.set = {});
  $('tYears').innerHTML = yearsOf().map(v => `<button type="button" class="tab" data-ty="${v}" aria-pressed="${v === y}">${v}</button>`).join('');
  $('tTitle').textContent = t(SELF() ? 'tTitleSelf' : 'tTitleEmp', y);
  const R = CORE.rulesFor(y);
  $('tRules').innerHTML = R.exact ? '' : t('tRulesOf', y, R.year);
  $('tRules').hidden = R.exact;
  const field = (id, label, val, hint, type = 'num') => type === 'check'
    ? `<label class="chk"><input type="checkbox" data-s="${id}"${val ? ' checked' : ''}> ${label}</label>`
    : `<label class="fld"><span>${label}</span><input inputmode="numeric" data-s="${id}" value="${val ? num(val) : ''}" placeholder="0" autocomplete="off">${hint ? `<small>${hint}</small>` : ''}</label>`;
  // rows of a statement: whole euros, fitted so the rows add up to the line under them as shown
  const row = (l, v, cls, sub) => tr(`<th scope="row">${l}${sub ? `<small>${sub}</small>` : ''}</th><td>${num(v)}</td>`, cls);
  if (!SELF()) {
    const x = CORE.employeeTax(S, I, y), A = CORE.T26.allowance;
    $('tIn').innerHTML = field('km', t('tKm'), set.km, t('tKmHint')) + field('days', t('tDays'), set.days, t('tDaysHint')) + field('hoDays', t('tHo'), set.hoDays, t('tHoHint')) +
      field('zve', t('tZve'), set.zve, t('tZveHint')) + field('kids', t('tKids'), set.kids, '') + field('joint', t('tJoint'), set.joint, '', 'check');
    const [w, ph, co, ho] = CORE.fit([x.work, x.phone, x.commute, x.home], x.wk), wkR = w + ph + co + ho, alR = Math.min(wkR, A);
    const exR = Math.round(x.extra), unR = exR - (wkR - alR);
    const km = x.km > 20 && x.kmNear !== CORE.T26.km ? `20 km × ${eur2(x.kmNear)} + ${num(x.km - 20)} km × ${eur2(CORE.T26.km)}` : `${num(x.km)} km × ${eur2(x.kmNear)}`;
    const [dn, ch] = CORE.fit([x.donations, x.child], x.sa);
    $('tBody').innerHTML = `<div class="cols2"><div class="exhibit"><div class="label">${t('tWk')}</div><table class="ledger"><tbody>` +
      row(t('tWork'), w, '', t(x.union ? 'tWorkSub' : 'tWorkSubAll')) + row(t('tPhone'), ph, '', t('tPhoneSub')) + row(t('tCommute'), co, '', t('tCommuteSub', km, num(+set.days || 0))) +
      row(t('tHome'), ho, '', t('tHomeSub')) + row(t('tWkSum'), wkR, 'total') + row(t('tAllow'), -alR, 'neg') +
      (x.union ? row(t('tUnion'), unR, '', t('tUnionSub')) : '') + row(t('tExtra'), exR, 'sum') + `</tbody></table>` +
      `<p class="note">${x.extra <= 0 ? t('tExtraNo', eur(A - x.wk)) : x.wk > A ? t('tExtraYes', `<span class="hl nw">${eur(x.extra)}</span>`) : t('tUnionOnly', `<span class="hl nw">${eur(x.union)}</span>`)}</p></div>` +
      `<div class="exhibit"><div class="label">${t('tOther')}</div><table class="ledger"><tbody>` + row(t('c_donations'), dn, '', t('tDonSub')) +
      row(t('c_childcare'), ch, '', t('tChildSub', eur(x.childPaid))) + row(t('tSa'), dn + ch, 'sum') + `</tbody></table>` +
      `<div class="label" style="margin-top:24px">${t('t35a')}</div><table class="ledger"><tbody>` + row(t('t35aHelp'), x.helpPaid, '', t('t35aHelpSub')) + row(t('t35aCraft'), x.craftPaid, '', t('t35aCraftSub')) +
      (x.miniPaid ? row(t('t35aMini'), x.miniPaid, '', t('t35aMiniSub')) : '') + row(t('t35aCredit'), x.credit, 'sum') + `</tbody></table><p class="small">${t('t35aSub')}</p></div></div>` +
      `<div class="exhibit"><div class="label">${t('tEffect')}</div><p class="lead-ish">${x.save != null ? t('tSave', `<span class="hl nw">${eur(x.save)}</span>`, eur(+set.zve), eur(x.extra + x.sa)) : t('tSaveNeed')}${x.credit ? ' ' + t('tSaveCredit', eur(x.credit)) : ''}</p>` +
      `<p class="small">${t('tHealth', eur(x.health))} ${t('tIns', eur(x.insurance))}</p></div>`;
  } else {
    const x = CORE.selfTax(S, I, y, todayIso());
    const dedHint = !(+set.ded > 0) && x.health >= 100 ? `${t('tDedFound', eur(x.health))} <button type="button" class="linkbtn" data-ded="${Math.round(x.health)}">${t('tDedUse')}</button>` : t('tDedHint');
    $('tIn').innerHTML = field('vat', t('tVat'), set.vat, '', 'check') + (S.profile === 'trade' ? field('hebesatz', t('tHeb'), set.hebesatz || 410, t('tHebHint')) : '') +
      field('ded', t('tDed'), set.ded, dedHint) + field('joint', t('tJoint'), set.joint, '', 'check') + (set.joint ? field('partner', t('tPartner'), set.partner, '') : '');
    const net = x.vat ? 1 / (1 + CORE.T26.vat) : 1, KS = ['goods', 'equipment', 'premises', 'travel', 'meals', 'other'].filter(k => x.costs[k]);
    const [incR, ...costR] = CORE.fit([x.incNet, ...KS.map(k => -x.costs[k] * net * (k === 'meals' ? CORE.T26.mealsPct : 1))], x.profit);
    const tx = x.t, parts = [tx.est, tx.soli, tx.gew, -tx.alone], [eR, sR, gR, aR] = CORE.fit(parts, tx.own);
    const keepFits = x.due >= x.paid, [dR, pR] = keepFits ? CORE.fit([x.due, -x.paid], x.keep) : [Math.round(x.due), -Math.round(x.paid)];
    $('tBody').innerHTML = `<div class="cols2"><div class="exhibit"><div class="label">${t('tEur', y, num(x.n))}</div><table class="ledger"><tbody>` +
      row(t('c_bizincome'), incR, 'start', x.vat ? t('tNet') : '') + KS.map((k, i) => row(t('c_biz_' + k), costR[i], 'neg', k === 'meals' ? t('tMeals') : '')).join('') +
      row(t('tProfit'), incR + sum(costR), 'sum') + `</tbody></table>` + (x.big.length ? `<p class="small">${t('tGwg', num(x.big.length))}</p>` : '') + `</div>` +
      `<div class="exhibit"><div class="label">${t('tReserve')}</div><table class="ledger"><tbody>` + row(t('tFull'), x.full, '', x.n < 12 ? t('tFullSub', num(x.n)) : '') +
      row(t('tEst'), eR, '') + (tx.soli ? row(t('tSoli'), sR, '') : '') + (tx.gew ? row(t('tGew'), gR, '') : '') + (tx.alone ? row(t('tAlone'), aR, 'neg', t('tAloneSub')) : '') +
      row(t('tTotal'), eR + sR + gR + aR, 'total') + row(t('tDue', num(x.n)), dR, '') + row(t('tPaid'), pR, x.paid ? 'neg' : '') + row(t('tKeep'), keepFits ? dR + pR : 0, 'sum') + `</tbody></table>` +
      `<p class="note">${t('tShare', `<span class="hl nw">${pct(x.share)}</span>`)}${x.vat ? ' ' + t('tShareVat') : ''}</p></div></div>` +
      (x.vat ? `<div class="exhibit"><div class="label">${t('tVatH')}</div><p>${t('tVatLine', eur(x.vatDue), eur(x.vatPaid))}</p></div>` : '') +
      (x.kuWarn ? `<p class="flag-p">${t('tKu')}</p>` : '');
  }
  $('tList').textContent = t(SELF() ? 'tListSelf' : 'tListEmp', y);
}
const sum = a => a.reduce((s, v) => s + v, 0);

/* ---------- your data ---------- */
function renderData() {
  const by = k => S.tx.filter(x => x.how === k).length, n = S.tx.length, uns = S.tx.filter(x => !x.cat).length;
  // the visitor's verdict on the sorting: payments the tracker sorted that the visitor then changed. What it had chosen
  // is kept from the first change (was); for older data, a rule that disagrees with the visitor's choice counts
  const changed = S.tx.filter(x => x.how === 'user' && (x.was !== undefined ? x.was != null && x.was !== x.cat : x._r && x._r !== x.cat)).length;
  const auto = by('rule') + by('memory') + by('model') + changed;
  $('dSort').innerHTML = `<table class="ledger"><tbody>` + [['d_rule', by('rule')], ['d_user', by('user')], ['d_memory', by('memory')], ['d_model', by('model')], ['d_unsorted', uns]]
    .map(([k, v]) => tr(`<th scope="row">${t(k)}</th><td>${num(v)}</td><td class="u">${pct(v / n)}</td>`)).join('') + tr(`<th scope="row">${t('total')}</th><td>${num(n)}</td><td></td>`, 'sum') + `</tbody></table>` +
    `<p class="note">${auto ? t('dKept', num(auto), num(changed), `<b>${pct((auto - changed) / auto, 1)}</b>`) : ''} ${by('user') ? t('dLearned', num(by('user')), `<b>${num(by('memory'))}</b>`) : t('dLearnedNone')}</p>` +
    `<p class="small">${t('dRules', num(Math.round(CORE.RULE_WORDS / 50) * 50))}</p>`;
  // the link to the risk check
  if (!SELF()) { $('dLink').innerHTML = `<p>${t('lEmployee')}</p>`; }
  else {
    const L = CORE.linkTotals(S, I);
    let back = null; try { back = JSON.parse(localStorage.getItem(BACK)); } catch (e) {}
    $('dLink').innerHTML = `<label class="chk"><input type="checkbox" id="linkOn"${S.link ? ' checked' : ''}> ${t('lOn')}</label><p class="small">${t('lWhat')}</p>` +
      (L ? `<table class="ledger"><caption>${t('lTotals', monthName(L.from), monthName(L.to))}</caption><tbody>` +
        [['lRev', L.rev], ['lFood', L.food], ['lRent', L.rent], ['lFuel', L.fuel], ['lEbit', L.ebit], ['lSurplus', L.surplus], ...(L.cash != null ? [['lCash', L.cash]] : [])].map(([k, v]) => tr(`<th scope="row">${t(k)}</th><td>${num(v)}</td>`)).join('') + `</tbody></table>` : `<p class="small">${t('lNeed')}</p>`) +
      (S.link ? `<p class="actions tight"><a class="btn" href="${P.root}${P.lang === 'de' ? '?lang=de&' : '?'}from=tracker#import">${t('lOpen')}</a></p>` : '') +
      (S.link && back && back.lost != null ? `<p class="note">${t('lBack', monthName(back.asOf), `<span class="hl nw">${eur(back.lost)}</span>`, pct(back.share))}${L && L.surplus > 0 ? ' ' + t('lBackMonths', eur(L.surplus), num(back.lost / L.surplus)) : ''}</p>` : '');
  }
}
function writeLink() {
  try {
    if (S && S.link && SELF() && S.tx.length) { const L = CORE.linkTotals(S, I || CORE.index(S, todayIso())); if (L) localStorage.setItem(LINK, JSON.stringify(L)); }
    else localStorage.removeItem(LINK);
  } catch (e) {}
}

/* ---------- downloads: CSV, backup, PDF ---------- */
function download(name, data, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], {type}));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}
const csvNum = v => P.lang === 'de' ? v.toFixed(2).replace('.', ',') : v.toFixed(2);
const csvLine = cells => cells.map(v => { const s = String(v ?? ''); return /[";,\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(P.lang === 'de' ? ';' : ',');
function taxLine(x) {
  const c = x.cat;
  if (SELF()) return CORE.GROUP[c] === 'business' || c === 'bizincome' ? t('tl_' + c) : c === 'taxes' ? t('tl_taxes') : c === 'insurance' || c === 'donations' || c === 'childcare' ? t('tl_' + c) : '';
  if (c === 'work' && CORE.UNION.test(CORE.prep(x)._tt)) return t('tl_union');
  return ['work', 'telecom', 'donations', 'childcare', 'household', 'insurance', 'health'].includes(c) ? t('tl_' + c) : '';
}
function exportAll() {
  const lines = [csvLine(t('csvHead').split('|'))];
  for (const x of [...S.tx].sort((p, q) => p.d < q.d ? -1 : 1)) lines.push(csvLine([x.d, x.who, x.what, x.kind, csvNum(x.a), catName(x.cat), x.how ? t('hw_' + x.how) : '', taxLine(x)]));
  download(t('fileAll'), '﻿' + lines.join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
}
function exportTaxList() {
  const y = VIEW.tyear || VIEW.year, lines = [csvLine(t('csvTaxHead').split('|'))];
  for (const x of [...S.tx].filter(x => x.d.startsWith(y) && taxLine(x)).sort((p, q) => p.d < q.d ? -1 : 1))
    lines.push(csvLine([x.d, x.who, x.what, csvNum(x.a), catName(x.cat), taxLine(x), x.src === 'manual' ? t('csvCash') : '']));
  download(t('fileTax', y), '﻿' + lines.join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
}
function exportYear() {
  const y = VIEW.year, lines = [csvLine(t('csvYearHead').split('|'))];
  for (let k = 1; k <= 12; k++) { const f = I.fig[`${y}-${pad(k)}`]; if (f) lines.push(csvLine([`${y}-${pad(k)}`, csvNum(f.income), csvNum(f.fixed), csvNum(f.living), csvNum(f.business), csvNum(f.tax), csvNum(f.left)])); }
  download(t('fileYear', y), '﻿' + lines.join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
}
function backup() { download(t('fileBackup', todayIso()), JSON.stringify({app: 'mrm-tracker', v: 1, saved: new Date().toISOString(), data: {...S, tx: S.tx.map(CORE.strip)}}), 'application/json'); }
function restore(text) {
  try {
    const j = JSON.parse(text), d = j && j.app === 'mrm-tracker' ? j.data : null;
    if (!d || !Array.isArray(d.tx)) throw new Error('format');
    S = {...fresh(), ...d}; VIEW.ym = null; VIEW.year = null; VIEW.tyear = null;
    refresh();
    say(t('restored', num(S.tx.length)));
  } catch (e) { say(t('errBackup'), true); }
}
let pdfLoading = null;
const loadPdf = () => window.jspdf ? Promise.resolve(window.jspdf) : (pdfLoading ||= new Promise((ok, no) => {
  const s = document.createElement('script'); s.src = P.root + 'vendor/jspdf.umd.min.js';
  s.onload = () => ok(window.jspdf); s.onerror = () => { pdfLoading = null; no(new Error('jspdf')); }; document.head.appendChild(s);
}));
const pdfText = x => String(x).replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[−‒–]/g, '-').replace(/[    ]/g, ' ').replace(/[^\x20-\x7e -ÿ€]/g, '');
async function pdf(kind) {
  let lib;
  try { lib = await loadPdf(); } catch (e) { say(t('errPdf'), true, 'dStatus'); return; }
  const doc = new lib.jsPDF({unit: 'mm', format: 'a4', compress: true}), L = 18, W = 174, INK = [31, 42, 58], MUTED = [86, 97, 112], LOSS = [179, 38, 30];
  let y = 20;
  const room = h => { if (y + h > 282) { doc.addPage(); y = 18; } };
  const text = (s, size = 10, bold = false, color = INK) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); doc.setTextColor(...color); const lines = doc.splitTextToSize(pdfText(s), W); room(lines.length * size * .45 + 2); doc.text(lines, L, y); y += lines.length * size * .45 + 2; };
  const rule = (w = .3) => { doc.setDrawColor(...INK); doc.setLineWidth(w); doc.line(L, y, L + W, y); };
  const table = (head, rows, sumRow) => {
    const n = head.length, cw = [W - (n - 1) * 26, ...Array(n - 1).fill(26)];
    const line = (cells, bold, color) => { room(6); let x = L; cells.forEach((c, i) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(9.5); doc.setTextColor(...(color || INK)); const s = pdfText(c); if (i) doc.text(s, x + cw[i], y, {align: 'right'}); else doc.text(doc.splitTextToSize(s, cw[0] - 2)[0], x, y); x += cw[i]; }); y += 5.6; };
    line(head, true, MUTED); y -= 1.6; rule(.5); y += 4.6;
    rows.forEach(r => line(r.cells, false, r.neg ? LOSS : INK));
    if (sumRow) { y -= 3.4; rule(.3); y += 4.4; line(sumRow, true); y -= 3.6; rule(.3); y += .9; rule(.3); y += 5; }
    y += 2;
  };
  text(t('pdfTitle'), 9, false, MUTED);
  if (kind === 'month') {
    const ym = VIEW.ym, f = I.fig[ym];
    text(monthName(ym), 20, true); y += 1;
    text(t('pdfSub', dateStr(todayIso(), true)), 9, false, MUTED); y += 3;
    const uI = usual(ym, g => g.income), U = k => usual(ym, g => g[k]);
    const rows = [{cells: [t('fIncome'), num(f.income), uI == null ? '-' : num(uI)]}];
    for (const k of ['fixed', 'living', 'business']) if (f[k]) rows.push({cells: [t('g_' + k), num(-f[k]), U(k) == null ? '-' : num(-U(k))], neg: true});
    if (f.tax) rows.push({cells: [t('g_tax'), num(-f.tax), U('tax') == null ? '-' : num(-U('tax'))], neg: true});
    table(['', t('thisMonth') + ' (€)', t('usualCol') + ' (€)'], rows, [t('fLeft'), num(f.left), U('left') == null ? '-' : num(U('left'))]);
    const A = CORE.alertsFor(S, I, ym, running(ym) && ym !== CORE.ymOf(todayIso()) ? I.lastDate : todayIso(), REGS);
    text(t('advice'), 12, true);
    (A.length ? A.slice(0, 8) : [null]).forEach(a => text('- ' + (a ? adviceLine(a).replace(/<button.*?<\/button>/g, '') : t('aNone')), 9.5));
    y += 3; text(t('byCat'), 12, true);
    const cats = Object.entries(f.out).filter(e => Math.abs(e[1]) > 0.5).sort((a, b) => b[1] - a[1]);
    table([t('catCol'), t('thisMonth') + ' (€)', t('usualCol') + ' (€)'], cats.map(([c, v]) => { const u = c === 'unsorted' ? null : usual(ym, g => g.out[c] || 0); return {cells: [catName(c), num(v), u == null ? '-' : num(u)]}; }));
    const act = REGS.filter(r => r.active);
    if (act.length) { text(t('regular'), 12, true); table([t('regWho'), t('regAmount') + ' (€)', t('regMonthly') + ' (€)'], act.map(r => ({cells: [r.who + (r.isNew ? ` (${t('flagNew')})` : '') + (r.rise ? ` (${t('flagRise')})` : ''), num(r.amount, 2), num(r.monthly, 2)]}))); }
  } else {
    const yv = VIEW.year;
    text(t('yTitle', yv), 20, true); y += 1;
    text(t('pdfSub', dateStr(todayIso(), true)), 9, false, MUTED); y += 3;
    // a bar for each month: income and spending
    const ms = []; for (let k = 1; k <= 12; k++) ms.push(`${yv}-${pad(k)}`);
    const F = ms.map(m => I.fig[m]), mx = Math.max(1, ...F.filter(Boolean).map(f => Math.max(f.income, f.spend + f.tax))), ch = 42, bw = W / 12;
    room(ch + 10);
    F.forEach((f, i) => {
      const x = L + i * bw;
      doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...MUTED); doc.text(pdfText(monthShort(ms[i])), x + bw / 2, y + ch + 4, {align: 'center'});
      if (!f) return;
      const hi = f.income / mx * ch, ho = (f.spend + f.tax) / mx * ch;
      doc.setDrawColor(...INK); doc.setLineWidth(.3); doc.rect(x + 2, y + ch - hi, bw / 2 - 3, hi, 'S');
      doc.setFillColor(...(f.left < 0 ? LOSS : INK)); doc.rect(x + bw / 2, y + ch - ho, bw / 2 - 3, ho, 'F');
    });
    doc.setDrawColor(...INK); doc.line(L, y + ch, L + W, y + ch);
    y += ch + 9;
    text(`${t('fIncome')}: ${t('pdfOutline')}    ${t('chartOut')}: ${t('pdfFilled')}`, 8, false, MUTED); y += 2;
    const rows = ms.filter(m => I.fig[m]).map(m => { const f = I.fig[m]; return {cells: [monthName(m), num(f.income), num(f.spend), num(f.tax), num(f.left)], neg: f.left < 0}; });
    const tot = k => F.filter(Boolean).reduce((s, f) => s + f[k], 0), inc = tot('income'), sp = tot('spend'), tx = tot('tax');
    table([t('colMonth'), t('fIncome') + ' (€)', t('fSpend') + ' (€)', t('g_tax') + ' (€)', t('fLeft') + ' (€)'], rows, [t('total'), num(inc), num(sp), num(tx), num(inc - sp - tx)]);
    const byC = {}; for (const f of F.filter(Boolean)) for (const [c, v] of Object.entries(f.out)) byC[c] = (byC[c] || 0) + v;
    text(t('y_cats'), 12, true);
    table([t('catCol'), t('fSpend') + ' (€)', t('share')], Object.entries(byC).filter(e => e[1] > 0.5).sort((a, b) => b[1] - a[1]).map(([c, v]) => ({cells: [catName(c), num(v), pct(v / sp)]})));
    if (!SELF()) {
      const x = CORE.employeeTax(S, I, yv);
      text(t('tWk'), 12, true);
      const [w, ph, co, ho] = CORE.fit([x.work, x.phone, x.commute, x.home], x.wk), wkR = w + ph + co + ho, alR = Math.min(wkR, CORE.T26.allowance), exR = Math.round(x.extra);
      table(['', '€'], [[t('tWork'), w], [t('tPhone'), ph], [t('tCommute'), co], [t('tHome'), ho], [t('tAllow'), -alR], ...(x.union ? [[t('tUnion'), exR - (wkR - alR)]] : [])]
        .map(([l, v]) => ({cells: [l, num(v)], neg: v < 0})), [t('tExtra'), num(exR)]);
      table(['', '€'], [[t('c_donations'), x.donations], [t('c_childcare'), x.child], [t('t35aCredit'), x.credit]].map(([l, v]) => ({cells: [l, num(v)]})));
    } else {
      const x = CORE.selfTax(S, I, yv, todayIso());
      text(t('tReserve'), 12, true);
      table(['', '€'], [[t('c_bizincome'), x.incNet], [t('tCosts'), -x.ded], [t('tProfit'), x.profit], [t('tFull'), x.full], [t('tTotal'), x.t.own], [t('tPaid'), -x.paid]].map(([l, v]) => ({cells: [l, num(v)], neg: v < 0})), [t('tKeep'), num(x.keep)]);
    }
  }
  y += 2; text(t('pdfFoot'), 8, false, MUTED);
  const name = kind === 'month' ? t('filePdfMonth', VIEW.ym) : t('filePdfYear', VIEW.year);
  doc.save(name);
  count('pdf');
}

/* ---------- wiring ---------- */
$('file').addEventListener('change', e => { readFiles([...e.target.files]); e.target.value = ''; });
const drop = $('drop');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => readFiles([...e.dataTransfer.files]));
$('examples').addEventListener('click', e => { const b = e.target.closest('[data-ex]'); if (b) loadExample(b.dataset.ex); });
$('mapper').addEventListener('submit', applyMapper);
$('mapHead').addEventListener('change', mapCols);
$('mapCancel').addEventListener('click', () => { $('mapper').hidden = true; say(''); });
$('quick').addEventListener('submit', quickAdd);
['input', 'change'].forEach(ev => $('quick').addEventListener(ev, e => { if (e.target.id !== 'qAmount' || ev === 'change') quickSuggest(); }));
$('qDate').value = todayIso();
$('profile').addEventListener('change', e => { S.profile = e.target.value; refresh(); });
const tabs = $('tabs');
tabs.addEventListener('click', e => { const b = e.target.closest('[role=tab]'); if (b) setTab(b.id.slice(4)); });
tabs.addEventListener('keydown', e => {
  const i = TABS.indexOf(VIEW.tab), k = {ArrowRight: 1, ArrowLeft: -1, Home: -i, End: TABS.length - 1 - i}[e.key];
  if (k == null) return; e.preventDefault(); setTab(TABS[(i + k + TABS.length) % TABS.length], true);
});
const stepMonth = k => { VIEW.ym = CORE.addM(VIEW.ym, k); render(); };
$('mPrev').addEventListener('click', () => stepMonth(-1)); $('mNext').addEventListener('click', () => stepMonth(1));
$('pPrev').addEventListener('click', () => stepMonth(-1)); $('pNext').addEventListener('click', () => stepMonth(1));
$('mAdvice').addEventListener('click', e => { if (e.target.closest('[data-go=unsorted]')) { VIEW.filter = 'unsorted'; setTab('pay'); } });
$('mCats').addEventListener('change', e => {
  const c = e.target.dataset.b; if (!c) return;
  const v = CORE.toNum(e.target.value, P.lang === 'de' ? ';' : ',');
  if (v > 0) S.budgets[c] = Math.round(v); else delete S.budgets[c];
  save(); renderMonth();
});
$('pFilter').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (b) { VIEW.filter = b.dataset.f; renderPay(); } });
let searchT = null;
$('pSearch').addEventListener('input', e => { clearTimeout(searchT); searchT = setTimeout(() => { VIEW.q = e.target.value; renderPay(); }, 150); });
$('pTable').addEventListener('change', e => { const s = e.target.closest('.catsel'); if (s) setCat(s.closest('tr').dataset.id, s.value); });
$('pTable').addEventListener('click', e => {
  const b = e.target.closest('.del'); if (!b) return;
  const id = b.closest('tr').dataset.id; S.tx = S.tx.filter(x => x.id !== id);
  if (!S.tx.length) { say(t('emptyNow')); }
  refresh(); say(t('deleted'), false, 'pStatus');
});
$('pStatus').addEventListener('click', e => {
  if (e.target.id === 'undoBtn') undo();
  if (e.target.id === 'allBtn') { (S.force ||= []).push(e.target.dataset.m); refresh(); say(t('setAllDone'), false, 'pStatus'); }
});
$('yTabs').addEventListener('click', e => { const b = e.target.closest('[data-y]'); if (b) { VIEW.year = b.dataset.y; renderYear(); } });
$('tYears').addEventListener('click', e => { const b = e.target.closest('[data-ty]'); if (b) { VIEW.tyear = b.dataset.ty; renderTax(); } });
$('tIn').addEventListener('change', e => {
  const k = e.target.dataset.s; if (!k) return;
  S.set[k] = e.target.type === 'checkbox' ? e.target.checked : Math.max(0, CORE.toNum(e.target.value, P.lang === 'de' ? ';' : ',') || 0);
  save(); renderTax();
});
$('tIn').addEventListener('submit', e => e.preventDefault());
$('tIn').addEventListener('click', e => { const b = e.target.closest('[data-ded]'); if (b) { S.set.ded = +b.dataset.ded; save(); renderTax(); } });
$('yPdf').addEventListener('click', () => pdf('year'));
$('yCsv').addEventListener('click', exportYear);
$('tCsv').addEventListener('click', exportTaxList);
$('dPdfM').addEventListener('click', () => pdf('month'));
$('dPdfY').addEventListener('click', () => pdf('year'));
$('dCsv').addEventListener('click', exportAll);
$('dBackup').addEventListener('click', backup);
$('dRestore').addEventListener('change', async e => { const f = e.target.files[0]; if (f) restore(await f.text()); e.target.value = ''; });
$('dLink').addEventListener('change', e => { if (e.target.id === 'linkOn') { S.link = e.target.checked; save(); renderData(); if (S.link) count('link'); } });
let armed = null;
$('dDelete').addEventListener('click', e => {
  if (!armed) { armed = setTimeout(() => { armed = null; e.target.textContent = t('dDelete'); }, 5000); e.target.textContent = t('dDeleteSure'); return; }
  clearTimeout(armed); armed = null;
  try { [KEY, LINK, BACK].forEach(k => localStorage.removeItem(k)); } catch (er) {}
  S = null; I = null; e.target.textContent = t('dDelete'); VIEW.tab = 'month';
  render(); say(t('deletedAll')); window.scrollTo({top: 0, behavior: reduced() ? 'auto' : 'smooth'});
});

// the site's data for the price block (same origin; the page works without it)
fetch(P.root + 'data.json').then(r => r.ok ? r.json() : null).then(d => { DATA = d; if (S && VIEW.tab === 'year') renderYear(); }).catch(() => {});
const h = location.hash.slice(1);
if (TABS.includes(h)) VIEW.tab = h;
if (S && S.tx.length) refresh(); else render();
window.TR_TEST = {CORE, get S() { return S; }, get I() { return I; }, VIEW, refresh, setCat, undo, addTx, loadExample, render};   // for the browser checks
})();

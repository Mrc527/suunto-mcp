import type en from "../en/legal.js";

/** Translations (it): legal. Every key of ../en/legal.ts, the same placeholders and markup. */
export default {
  // Shared by both pages
  "legal.updated": "Ultimo aggiornamento: {date}",
  "legal.onThisPage": "In questa pagina",
  "legal.englishPrevails": "Questa pagina è disponibile anche in altre lingue. Se una traduzione differisce dalla versione inglese, fa fede la versione inglese.",
  "legal.seeTerms": "Vedi anche le <a href=\"/terms\">condizioni d'uso</a>.",
  "legal.seePrivacy": "Vedi anche l'<a href=\"/privacy\">informativa sulla privacy</a>.",
  "legal.duration.minutes.one": "{n} minuto",
  "legal.duration.minutes.other": "{n} minuti",
  "legal.duration.hours.one": "{n} ora",
  "legal.duration.hours.other": "{n} ore",
  "legal.duration.days.one": "{n} giorno",
  "legal.duration.days.other": "{n} giorni",

  // Privacy policy
  "legal.privacy.title": "Informativa sulla privacy",
  "legal.privacy.intro": "Questa informativa spiega quali dati {app} memorizza su di te, perché, per quanto tempo e chi altro li riceve. In breve: conserviamo solo ciò che serve al servizio, la tua password Suunto non arriva mai a questo server, i tuoi token Suunto sono memorizzati in forma crittografata e i tuoi allenamenti e dati sulla salute non vengono memorizzati.",
  "legal.privacy.introAnalytics": "Questa informativa spiega quali dati {app} memorizza su di te, perché, per quanto tempo e chi altro li riceve. In breve: a parte l'<a href=\"#analytics\">analisi web</a>, conserviamo solo ciò che serve al servizio, la tua password Suunto non arriva mai a questo server, i tuoi token Suunto sono memorizzati in forma crittografata e i tuoi allenamenti e dati sulla salute non vengono memorizzati.",

  "legal.privacy.controller.title": "Chi è responsabile",
  "legal.privacy.controller.text": "{app} su {site} è gestito da {operator}, Lugano, Svizzera. {operator} è responsabile dei tuoi dati personali: è il titolare del trattamento ai sensi della legge federale svizzera sulla protezione dei dati (LPD) e, ove applicabile, del regolamento generale dell'UE sulla protezione dei dati (GDPR).",
  "legal.privacy.controller.contact": "Per qualsiasi domanda sui tuoi dati, o per esercitare i tuoi diritti, scrivi a {email}.",

  "legal.privacy.data.title": "Cosa memorizziamo e perché",
  "legal.privacy.data.lead": "Memorizziamo solo ciò che serve al funzionamento del servizio:",
  "legal.privacy.data.leadAnalytics": "A parte l'<a href=\"#analytics\">analisi web</a>, memorizziamo solo ciò che serve al funzionamento del servizio:",
  "legal.privacy.data.account": "<strong>Il tuo account.</strong> Il tuo indirizzo e-mail e la password che hai scelto per {app}. La password viene memorizzata solo come hash scrypt, quindi non possiamo vederla. Memorizziamo anche quando hai creato l'account e quando hai eseguito l'ultimo accesso, e se l'account è disattivato o è un account amministratore. Questi dati ci servono per fornirti un account e proteggerlo.",
  "legal.privacy.data.request": "<strong>La tua richiesta di accesso.</strong> Se richiedi l'accesso, il messaggio che scrivi all'amministratore, così che possa decidere. Viene eliminato quando la tua richiesta viene approvata. Se per questo servizio è configurato un server di posta e l'amministratore non ha disattivato le notifiche via e-mail, riceve anche per e-mail il tuo indirizzo e-mail e questo messaggio (vedi \"Chi riceve i tuoi dati\"). Quando la tua richiesta viene approvata e per questo servizio è configurato un server di posta, ricevi un'e-mail di benvenuto al tuo indirizzo, nella lingua che hai usato per la richiesta (salviamo questa lingua con il tuo account).",
  "legal.privacy.data.invite": "<strong>Codici di invito.</strong> Se ti registri con un codice di invito, l'invito conserva il tuo indirizzo e-mail e il momento in cui l'hai usato.",
  "legal.privacy.data.suunto": "<strong>Il tuo collegamento con Suunto.</strong> Il tuo nome utente Suunto, il token di accesso e il token di aggiornamento che Suunto rilascia quando colleghi qui il tuo account, quando scade il token di accesso, se il collegamento va rinnovato, e le tue impostazioni: unità di misura, modalità sola lettura e fuso orario, insieme al momento del collegamento e al risultato della richiesta di prova fatta in quel momento (quanti allenamenti avevi negli ultimi 30 giorni, oppure perché la richiesta non è riuscita). Sono memorizzati in forma crittografata con AES-256-GCM. Accedi sulla pagina di Suunto, quindi la tua password Suunto non arriva mai a questo server. Durante il collegamento conserviamo un hash di un codice monouso che scade dopo 10 minuti, per verificare che la risposta di Suunto sia proprio per te. Questi dati ci servono per raggiungere i tuoi dati Suunto per tuo conto.",
  "legal.privacy.data.apps": "<strong>App di IA collegate.</strong> Quando colleghi un'app di IA, memorizziamo la registrazione dell'app (il nome e gli indirizzi web che l'app indica per sé) e i token che le permettono di agire per il tuo account. I token sono memorizzati solo come hash. Memorizziamo anche quando è stato creato ogni collegamento e quando è stato usato l'ultima volta, così puoi vederlo e revocarlo.",
  "legal.privacy.data.activity": "<strong>Registro delle attività.</strong> Per ogni azione di un'app di IA (una chiamata a uno strumento, ad esempio <code>suunto_list_workouts</code>), registriamo l'ora, l'app, lo strumento, la durata e se ha funzionato. Non registriamo cosa è stato letto o scritto: niente allenamenti, frequenza cardiaca, sonno, posizioni, percorsi o punti di interesse. Le voci più recenti le vedi nella pagina App collegate. Noi usiamo il registro per individuare errori e abusi. L'amministratore ne vede anche delle statistiche, per ogni account e in totale: quante azioni, quali strumenti e app, e quante non sono riuscite. Contiamo anche le richieste inviate a Suunto per il tuo account, solo con l'ora di ciascuna, per rispettare i limiti per utente. Questo conteggio viene cancellato dopo 8 giorni.",
  "legal.privacy.data.sessions": "<strong>Sessioni del browser.</strong> Quando accedi, il tuo browser riceve in un cookie un codice di sessione casuale. Ne memorizziamo solo un hash, insieme al momento in cui è stato creato e alla sua scadenza.",
  "legal.privacy.data.resets": "<strong>Link di reimpostazione della password.</strong> Quando chiedi di reimpostare la password, creiamo un codice casuale per il link nell'e-mail. Ne memorizziamo solo un hash, valido per un'ora, e lo cancelliamo un giorno dopo la scadenza. Ci serve perché il link funzioni, e una sola volta.",
  "legal.privacy.data.ip": "<strong>Indirizzo IP.</strong> Come ogni sito web, il server vede l'indirizzo IP di ogni richiesta. {app} lo conserva solo in memoria, al massimo per un giorno, per limitare i tentativi ripetuti, ad esempio troppi accessi. Non lo salva nel suo database né nel suo registro.",
  "legal.privacy.data.ipMcp": "<strong>Indirizzo IP.</strong> Come ogni sito web, il server vede l'indirizzo IP di ogni richiesta. {app} lo conserva solo in memoria, al massimo per un giorno, per limitare i tentativi ripetuti, ad esempio troppi accessi. Non lo salva nel suo database né nel suo registro. Per le richieste delle app di IA, invia inoltre l'indirizzo a Matomo (vedi <a href=\"#analytics\">Analisi web</a>).",
  "legal.privacy.data.log": "<strong>Registro del server.</strong> Il server scrive un breve registro tecnico di eventi come un accesso non riuscito, un nuovo account o un errore. Non contiene password, token, indirizzi IP né contenuti dei tuoi dati Suunto. Tuttavia, quando un'azione non riesce, il messaggio di errore può includere un breve dettaglio, come un valore rifiutato da Suunto.",

  "legal.privacy.content.title": "I tuoi allenamenti e i dati sulla salute non vengono memorizzati",
  "legal.privacy.content.text": "Quando un'app di IA chiede i tuoi allenamenti, l'attività giornaliera, la frequenza cardiaca, il sonno, il recupero, i percorsi o i punti di interesse, {app} li prende da Suunto e li passa all'app. Non vengono salvati nel database né su disco. Questo vale anche per i file FIT e le posizioni nei tuoi allenamenti e percorsi. Per risparmiare chiamate a Suunto, le risposte recenti restano nella memoria del server da 2 a 30 minuti (al massimo 20 MB per utente) e spariscono quando il server si riavvia. Il registro del server contiene solo i brevi dettagli sugli errori descritti sopra. La pagina del tuo account mostra il risultato della richiesta di prova fatta al momento del collegamento, e non interroga mai Suunto solo per mostrare la pagina.",
  "legal.privacy.content.sent": "I percorsi e i punti di interesse che la tua app di IA aggiunge vengono salvati nel tuo account Suunto, come se li avessi aggiunti tu nella Suunto App, e possono essere sincronizzati con il tuo orologio. {app} non li modifica né li elimina in seguito: puoi eliminarli nella Suunto App.",

  "legal.privacy.bases.title": "Basi giuridiche",
  "legal.privacy.bases.lead": "Trattiamo i tuoi dati in conformità con la LPD svizzera. Dove si applica il GDPR, il trattamento si fonda su queste basi giuridiche:",
  "legal.privacy.bases.contract": "<strong>Contratto</strong> (art. 6 par. 1 lett. b GDPR): per fornirti il servizio per cui hai creato un account, cioè il tuo account, il tuo collegamento con Suunto, le tue app collegate e il tuo registro delle attività.",
  "legal.privacy.bases.health": "<strong>Il tuo consenso esplicito</strong> (art. 9 par. 2 lett. a GDPR) per i dati sulla salute, come frequenza cardiaca, sonno e recupero: lo dai quando colleghi il tuo account Suunto e chiedi questi dati alla tua app di IA. Puoi revocarlo in qualsiasi momento rimuovendo il collegamento con Suunto.",
  "legal.privacy.bases.interest": "<strong>Legittimo interesse</strong> (art. 6 par. 1 lett. f GDPR): per mantenere il servizio sicuro e funzionante, con limiti ai tentativi ripetuti, il registro del server, i backup e la protezione dagli abusi.",
  "legal.privacy.bases.analytics": "<strong>Legittimo interesse</strong> (art. 6, par. 1, lett. f GDPR): per contare le visite e capire come vengono usate le pagine di questo sito (vedi <a href=\"#analytics\">Analisi web</a>).",
  "legal.privacy.bases.analyticsMcp": "<strong>Legittimo interesse</strong> (art. 6, par. 1, lett. f GDPR): per contare le visite e capire come vengono usati le pagine di questo sito e il servizio tramite le app di IA (vedi <a href=\"#analytics\">Analisi web</a>).",
  "legal.privacy.bases.analyticsUserId": "<strong>Legittimo interesse</strong> (art. 6, par. 1, lett. f GDPR): per contare le visite, capire come vengono usate le pagine di questo sito e sapere quale account le ha visitate dopo aver eseguito l'accesso (vedi <a href=\"#analytics\">Analisi web</a>).",
  "legal.privacy.bases.analyticsMcpUserId": "<strong>Legittimo interesse</strong> (art. 6, par. 1, lett. f GDPR): per contare le visite, capire come vengono usati le pagine di questo sito e il servizio tramite le app di IA, e sapere quale account li ha usati (vedi <a href=\"#analytics\">Analisi web</a>).",
  "legal.privacy.bases.law": "<strong>Obbligo legale</strong> (art. 6 par. 1 lett. c GDPR): quando la legge ci obbliga a conservare o a consegnare dei dati.",

  "legal.privacy.retention.title": "Per quanto tempo conserviamo i dati",
  "legal.privacy.retention.account": "<strong>Account:</strong> finché non lo elimini tu o l'amministratore.",
  "legal.privacy.retention.suunto": "<strong>Collegamento con Suunto:</strong> finché non lo rimuovi nella pagina Account Suunto o elimini il tuo account. A quel punto i token vengono eliminati da questo server e {app} chiede a Suunto di chiudere il collegamento. Un codice monouso usato durante il collegamento viene eliminato quando viene usato, e i codici scaduti vengono eliminati regolarmente.",
  "legal.privacy.retention.request": "<strong>Richieste di accesso:</strong> eliminate subito se rifiutate, e dopo 30 giorni se nessuno risponde. Il messaggio all'amministratore viene eliminato quando la richiesta viene approvata. Un'e-mail di notifica su una richiesta resta nella casella di posta dell'amministratore finché non la elimina.",
  "legal.privacy.retention.sessions": "<strong>Sessioni del browser:</strong> finché non esci, al massimo {lifetime}.",
  "legal.privacy.retention.resets": "<strong>Link di reimpostazione della password:</strong> un'ora, e il codice memorizzato viene cancellato un giorno dopo la scadenza del link.",
  "legal.privacy.retention.tokens": "<strong>Collegamenti delle app:</strong> un token di accesso è valido per {access}. Un collegamento termina quando lo revochi, oppure dopo {refresh} senza utilizzo. Ogni token viene eliminato un giorno dopo la sua scadenza.",
  "legal.privacy.retention.clients": "<strong>Registrazioni delle app</strong> (non collegate al tuo account): eliminate dopo un giorno se nessuno ha approvato l'app, altrimenti quando nessun collegamento la usa più, ma non prima di 90 giorni dalla prima approvazione.",
  "legal.privacy.retention.activity": "<strong>Registro delle attività:</strong> 90 giorni. <strong>Conteggio delle richieste a Suunto:</strong> 8 giorni.",
  "legal.privacy.retention.invites": "<strong>Inviti:</strong> finché l'amministratore non elimina l'invito. L'eliminazione del tuo account non rimuove il tuo indirizzo e-mail da un invito che hai usato: scrivici e lo elimineremo.",
  "legal.privacy.retention.log": "<strong>Registro del server:</strong> conservato in file di dimensione limitata (50 MB in totale). Le voci più vecchie vengono sovrascritte.",
  "legal.privacy.retention.backups": "<strong>Backup:</strong> viene fatta una copia del database prima di ogni aggiornamento del software o ritorno a una versione precedente, oppure manualmente, e vengono conservate solo le 10 copie più recenti. Le copie si trovano sullo stesso server. I dati che elimini possono restare in queste copie finché non vengono sostituite. Il tuo collegamento con Suunto vi resta crittografato.",

  "legal.privacy.recipients.title": "Chi riceve i tuoi dati",
  "legal.privacy.recipients.lead": "Non vendiamo i tuoi dati, non li condividiamo con inserzionisti e non li usiamo per addestrare modelli di IA. I tuoi dati vanno solo a:",
  "legal.privacy.recipients.suunto": "<strong>Suunto.</strong> Per raggiungere i tuoi dati, {app} invia a Suunto le richieste che fai tu o le tue app di IA, con il tuo token di accesso e la chiave di questo servizio: leggere allenamenti, file FIT, attività giornaliera, frequenza cardiaca, sonno, recupero, percorsi e punti di interesse, e aggiungere percorsi e punti di interesse. Suunto Oy è un titolare del trattamento autonomo per i dati del tuo account Suunto e li tratta secondo la propria informativa sulla privacy.",
  "legal.privacy.recipients.apps": "<strong>Le app di IA che colleghi.</strong> Ogni app che approvi, ad esempio Claude di Anthropic o ChatGPT di OpenAI, riceve i dati su allenamenti, salute, percorsi e punti di interesse che chiede e i risultati delle sue azioni. Ciò che l'app fa con questi dati è regolato dalle sue condizioni, dalla sua informativa sulla privacy e dalle tue impostazioni in quell'app. Non abbiamo alcun controllo su questo.",
  "legal.privacy.recipients.hosting": "<strong>Il nostro fornitore di hosting.</strong> {app} funziona su un server noleggiato da un fornitore di cloud hosting. Il fornitore conserva i dati per nostro conto e non può usarli per scopi propri.",
  "legal.privacy.recipients.admin": "<strong>L'amministratore.</strong> L'amministratore di {app} vede un elenco degli account con l'indirizzo e-mail, lo stato, se Suunto è collegato, l'ultimo accesso, il numero di chiamate a strumenti negli ultimi 7 giorni e i messaggi delle richieste di accesso. Le pagine di amministrazione non mostrano mai i tuoi token Suunto né i tuoi dati Suunto. Se per questo servizio è configurato un server di posta e l'amministratore non ha disattivato le notifiche via e-mail sulle richieste di accesso (sono attive per impostazione predefinita), riceve anche per e-mail l'indirizzo e-mail e il messaggio di ogni nuova richiesta, inviati tramite il server di posta di questo servizio.",
  "legal.privacy.recipients.matomo": "<strong>Matomo</strong> su <code>{host}</code>, gestito dal gestore: i dati sulle visite descritti in <a href=\"#analytics\">Analisi web</a>.",
  "legal.privacy.recipients.authorities": "<strong>Autorità</strong>, solo quando la legge lo richiede.",
  "legal.privacy.recipients.noTracking": "Non usiamo servizi di analisi, pubblicità o tracciamento, e queste pagine non caricano nulla da altri siti web.",
  "legal.privacy.recipients.analytics": "Non usiamo servizi pubblicitari. Per contare le visite usiamo Matomo, uno strumento di analisi web (vedi <a href=\"#analytics\">Analisi web</a>). A parte Matomo, queste pagine non caricano nulla da altri siti web.",

  "legal.privacy.transfers.title": "Dati in altri Paesi",
  "legal.privacy.transfers.text": "I dati che {app} memorizza sono conservati sul suo server e nei suoi backup, presso il fornitore di hosting. Suunto e le app di IA che colleghi possono trattare i tuoi dati in altri Paesi, tra cui gli Stati Uniti. Questo avviene perché scegli di usare i loro servizi. Se richiedi l'accesso, il tuo indirizzo e-mail e il tuo messaggio possono essere inviati per e-mail all'amministratore, e dopo l'approvazione puoi ricevere un'e-mail di benvenuto. Puoi ricevere un'e-mail per reimpostarla se hai dimenticato la password o un amministratore te la invia. In questi casi anche il fornitore del server di posta può trattarle. Le loro informative sulla privacy spiegano dove trattano i dati e come li proteggono.",

  "legal.privacy.security.title": "Come proteggiamo i tuoi dati",
  "legal.privacy.security.encryption": "Il tuo collegamento con Suunto, con i relativi token, è crittografato con AES-256-GCM. Le password di {app} sono memorizzate come hash scrypt, e codici di sessione, codici di reimpostazione, token e codici di invito sono memorizzati solo come hash.",
  "legal.privacy.security.transport": "Le connessioni a {app} usano HTTPS, e anche le connessioni a Suunto usano HTTPS.",
  "legal.privacy.security.web": "I moduli sono protetti contro le richieste falsificate, le pagine usano una rigorosa politica di sicurezza dei contenuti (Content Security Policy) e i tentativi ripetuti sono limitati.",
  "legal.privacy.security.server": "Il servizio funziona in un container isolato senza privilegi aggiuntivi, e il suo file system è di sola lettura, tranne la cartella dei dati.",
  "legal.privacy.security.token": "Poiché {app} comunica con Suunto per tuo conto, il server detiene la chiave di crittografia e può decrittografare i tuoi token Suunto. Per questo non ti chiede mai la tua password Suunto, ma solo i token, che puoi rimuovere in qualsiasi momento nella pagina <a href=\"/account\">Account Suunto</a>.",
  "legal.privacy.security.report": "Nessun sistema è perfettamente sicuro. Se trovi un problema di sicurezza, segnalalo a {email}. Ti risponderemo il prima possibile e correggeremo i problemi confermati.",

  "legal.privacy.rights.title": "I tuoi diritti",
  "legal.privacy.rights.lead": "Hai il diritto di sapere quali dati conserviamo su di te, di riceverne una copia, di farli correggere o cancellare, di limitarne l'uso o di opporti a esso, e di trasferirli altrove. Molte di queste cose puoi farle direttamente tu:",
  "legal.privacy.rights.suunto": "Modifica o rimuovi il tuo collegamento con Suunto nella pagina <a href=\"/account\">Account Suunto</a>. Per i dati nel tuo account Suunto, usa la Suunto App o rivolgiti a Suunto.",
  "legal.privacy.rights.apps": "Consulta le tue app collegate e il registro delle attività, e revoca l'accesso di qualsiasi app, nella pagina <a href=\"/account/connections\">App collegate</a>.",
  "legal.privacy.rights.delete": "Elimina il tuo account nella pagina <a href=\"/account/security\">Sicurezza</a>. In questo modo vengono eliminati subito il tuo account, il tuo collegamento con Suunto, le tue sessioni, i collegamenti delle tue app e il tuo registro delle attività. Le copie nei backup scompaiono man mano che i backup vengono sostituiti. I tuoi dati su Suunto restano intatti.",
  "legal.privacy.rights.email": "Per qualsiasi altra richiesta, scrivi a {email}. Rispondiamo entro 30 giorni.",
  "legal.privacy.rights.complaint": "Puoi anche presentare un reclamo a un'autorità per la protezione dei dati: in Svizzera l'Incaricato federale della protezione dei dati e della trasparenza (IFPDT), nell'UE l'autorità del Paese in cui vivi o lavori.",

  "legal.privacy.cookies.title": "Cookie",
  "legal.privacy.cookies.lead": "{app} usa solo i cookie necessari al suo funzionamento. Non ci sono cookie di tracciamento o pubblicitari. I cookie vengono inviati solo a questo sito, non possono essere letti dagli script della pagina e non vengono condivisi con nessuno.",
  "legal.privacy.cookies.leadAnalytics": "{app} in sé usa solo i cookie elencati qui sotto, necessari al suo funzionamento. Vengono inviati solo a questo sito, non possono essere letti dagli script della pagina e non vengono condivisi con nessuno. Non ci sono cookie pubblicitari. Per i cookie dell'analisi web, vedi <a href=\"#analytics\">Analisi web</a>.",
  "legal.privacy.cookies.session": "{name} mantiene attivo il tuo accesso. Viene eliminato quando esci e dura al massimo {lifetime}.",
  "legal.privacy.cookies.pre": "{name} protegge i moduli di accesso e di registrazione contro le richieste falsificate. Dura {lifetime}.",
  "legal.privacy.cookies.lang": "{name} ricorda la lingua che hai scelto nel menu delle lingue. Dura {lifetime}.",

  "legal.privacy.analytics.title": "Analisi web",
  "legal.privacy.analytics.text": "Usiamo Matomo, ospitato dal gestore su <code>{host}</code>, per capire come vengono usate le pagine di questo sito. Non viene usato quando approvi un'app di IA, né sulle pagine che rispondono a un modulo. Per ogni pagina contata, Matomo riceve: l'indirizzo della pagina senza ciò che segue un punto interrogativo o #, il suo titolo, l'indirizzo della pagina di un altro sito da cui arrivi (anch'esso senza quella parte; niente se arrivi da questo sito), i clic sui download e sui link verso altri siti, l'ora, la velocità di caricamento della pagina, il browser, il sistema operativo, il tipo di dispositivo, le dimensioni dello schermo e la lingua, e il tuo indirizzo IP. Se Matomo salva l'indirizzo IP per intero, abbreviato o per niente, e per quanto tempo conserva questi dati, dipende da come il gestore ha configurato Matomo.",
  "legal.privacy.analytics.textMcp": "Usiamo Matomo, ospitato dal gestore su <code>{host}</code>, per capire come vengono usate le pagine di questo sito. La pagina in cui approvi un'app di IA e le pagine che rispondono a un modulo non vengono contate. Per ogni pagina contata, Matomo riceve: l'indirizzo della pagina senza ciò che segue un punto interrogativo o #, il suo titolo, l'indirizzo della pagina di un altro sito da cui arrivi (anch'esso senza quella parte; niente se arrivi da questo sito), i clic sui download e sui link verso altri siti, l'ora, la velocità di caricamento della pagina, il browser, il sistema operativo, il tipo di dispositivo, le dimensioni dello schermo e la lingua, e il tuo indirizzo IP. Se Matomo salva l'indirizzo IP per intero, abbreviato o per niente, e per quanto tempo conserva questi dati, dipende da come il gestore ha configurato Matomo.",
  "legal.privacy.analytics.cookies": "Matomo imposta propri cookie per questo sito, che gli script della pagina possono leggere. Di norma sono <code>_pk_id</code> (un numero casuale del visitatore, 13 mesi), <code>_pk_ses</code> (la visita in corso, 30 minuti) e, se arrivi da un altro sito, <code>_pk_ref</code> (quale, 6 mesi); ogni nome termina con un codice di questo sito. Matomo può essere configurato per non usare cookie.",
  "legal.privacy.analytics.mcp": "<strong>Uso tramite le app di IA.</strong> Matomo conta anche come viene usato {app} tramite le app di IA. È il server stesso a inviargli questi eventi, e per questo non viene impostato alcun cookie. Per ogni azione di un'app di IA (una chiamata a uno strumento), Matomo riceve il nome dello strumento, se ha funzionato, quanto è durato e l'ora. Quando un'app di IA inizia a usare il servizio, Matomo riceve il nome che l'app si dà e l'ora. Ogni evento contiene lo stesso indirizzo fisso di questo servizio e un numero dall'aspetto casuale che rappresenta il tuo account. Il server calcola il numero con una chiave segreta: non contiene né il tuo indirizzo e-mail né l'identificativo del tuo account, ma con quella chiave può essere ricollegato al tuo account. Matomo non riceve nulla di ciò che l'app ha chiesto o di ciò che le è stato risposto, e nessun messaggio di errore. Gli account demo non vengono contati. Eliminando il tuo account qui, questi eventi non vengono cancellati da Matomo; per quanto tempo li conserva dipende da come il gestore lo ha configurato.",
  "legal.privacy.analytics.userId": "<strong>Il tuo indirizzo e-mail.</strong> Con ogni pagina che apri mentre hai eseguito l'accesso, e con ogni clic su una di queste pagine che Matomo conta, Matomo riceve anche l'indirizzo e-mail del tuo account {app}. Questo collega quelle visite al tuo account in Matomo, e Matomo può aggiungervi le pagine che hai visitato subito prima di accedere: chiunque possa vedere le statistiche in Matomo può vedere quali pagine ha visitato il tuo account e quando. Sono dati personali. Le pagine che apri dopo l'uscita dall'account e quelle di un account demo non contengono alcun indirizzo e-mail. Eliminando il tuo account qui, queste visite non vengono cancellate da Matomo; per quanto tempo le conserva dipende da come il gestore lo ha configurato.",
  "legal.privacy.analytics.mcpUserId": "<strong>Uso tramite le app di IA.</strong> Matomo conta anche come viene usato {app} tramite le app di IA. È il server stesso a inviargli questi eventi, e per questo non viene impostato alcun cookie. Per ogni azione di un'app di IA (una chiamata a uno strumento), Matomo riceve il nome dello strumento, se ha funzionato, quanto è durato e l'ora. Quando un'app di IA inizia a usare il servizio, Matomo riceve il nome che l'app si dà e l'ora. Ogni evento contiene lo stesso indirizzo fisso di questo servizio, l'indirizzo e-mail del tuo account {app} e un numero che il server calcola dal tuo account con una chiave segreta. L'indirizzo e-mail collega questi eventi al tuo account in Matomo: chiunque possa vedere le statistiche in Matomo può vedere quali strumenti ha usato il tuo account, con quali app e quando. Sono dati personali. Matomo non riceve nulla di ciò che l'app ha chiesto o di ciò che le è stato risposto, e nessun messaggio di errore. Gli account demo non vengono contati. Eliminando il tuo account qui, questi eventi non vengono cancellati da Matomo; per quanto tempo li conserva dipende da come il gestore lo ha configurato.",
  "legal.privacy.analytics.mcpNoIp": "Con questi eventi, Matomo non riceve né il tuo indirizzo IP né quello dell'app: l'indirizzo IP che vede è quello di questo server.",
  "legal.privacy.analytics.mcpIp": "Con ognuno di questi eventi, Matomo riceve anche l'indirizzo IP da cui è arrivata la richiesta dell'app di IA. Per un'app di IA ospitata, che si collega dai server del suo fornitore, è un indirizzo del fornitore; per un'app che si collega dal tuo dispositivo, è il tuo indirizzo IP. Da esso Matomo può stimare una posizione. Se Matomo salva l'indirizzo IP per intero, abbreviato o per niente dipende da come il gestore ha configurato Matomo.",

  "legal.privacy.children.title": "Minori",
  "legal.privacy.children.text": "{app} non è pensato per i minori. Per usarlo devi avere almeno 16 anni. Se pensi che un minore abbia creato un account, scrivici e lo elimineremo.",

  "legal.privacy.changes.title": "Modifiche a questa informativa",
  "legal.privacy.changes.text": "Aggiorniamo questa informativa quando cambiano il servizio o la legge. La data in alto indica l'ultima modifica. Se una modifica riguarda il modo in cui vengono usati i tuoi dati, lo segnaleremo su questo sito.",

  // Terms of use
  "legal.terms.title": "Condizioni d'uso",
  "legal.terms.intro": "Queste condizioni si applicano a {app} su {site}. Leggile prima di creare un account. Usando il servizio, le accetti.",

  "legal.terms.service.title": "Il servizio",
  "legal.terms.service.text": "{app} collega le app di IA al tuo account Suunto tramite la Suunto Cloud API ufficiale. È un progetto open source gratuito e indipendente, gestito da {operator}, Lugano, Svizzera. Non ci sono piani a pagamento né pubblicità.",

  "legal.terms.affiliation.title": "Nessun legame con Suunto o con i fornitori di IA",
  "legal.terms.affiliation.text": "{app} è un progetto open source indipendente. Usa la Suunto Cloud API ufficiale, ma non è realizzato né approvato da Suunto, Anthropic, OpenAI, Google o altri fornitori di IA, e non è affiliato a nessuno di loro. Suunto è un marchio registrato di Suunto Oy. {app} non usa grafiche né loghi di Suunto. Gli altri nomi di prodotti appartengono ai rispettivi proprietari.",

  "legal.terms.account.title": "Il tuo account",
  "legal.terms.account.age": "Devi avere almeno 16 anni.",
  "legal.terms.account.secret": "Usa un indirizzo e-mail che sia tuo e mantieni segreta la tua password di {app}. Non condividere il tuo account. Sei responsabile di ciò che accade con esso.",
  "legal.terms.account.approval": "I nuovi account possono richiedere l'approvazione dell'amministratore o un codice di invito. Nessuno ha diritto a un account.",

  "legal.terms.suunto.title": "Il tuo account Suunto",
  "legal.terms.suunto.text": "Colleghi il tuo account Suunto sulla pagina di accesso di Suunto. Collega solo un account Suunto che sia tuo. Le condizioni di <a href=\"{url}\">Suunto</a> continuano a valere per te. {app} dipende dalla Suunto Cloud API: se Suunto la modifica o la limita, o chiude l'accesso di questo servizio, {app} può smettere di funzionare o funzionare in modo diverso.",

  "legal.terms.health.title": "Non sono consigli medici",
  "legal.terms.health.text": "Frequenza cardiaca, sonno, recupero, allenamento e altri valori vengono dal tuo orologio e dalla Suunto App. {app} e le tue app di IA si limitano a trasmetterli e spiegarli, e le app di IA possono sbagliare. Non sono consigli medici e non sostituiscono un medico. Non prendere decisioni sulla tua salute basandoti solo su questi valori.",

  "legal.terms.safety.title": "Non per la navigazione o per decisioni di sicurezza",
  "legal.terms.safety.text": "Percorsi, punti di interesse e posizioni possono essere sbagliati, non aggiornati o pericolosi, soprattutto quando li ha creati un'app di IA. Non affidarti a {app} o alle tue app di IA per la navigazione o per decisioni di sicurezza. Controlla ogni percorso su una mappa prima di seguirlo, e tieni conto delle condizioni sul posto.",

  "legal.terms.ai.title": "Cosa fanno le tue app di IA",
  "legal.terms.ai.access": "Le app di IA che colleghi agiscono per tuo conto. Possono leggere i tuoi allenamenti, l'attività giornaliera, la frequenza cardiaca, il sonno, il recupero, i percorsi e i punti di interesse e, a meno che tu non attivi la modalità sola lettura, aggiungere percorsi e punti di interesse alla tua Suunto App. Le app di IA commettono errori, ad esempio in una distanza, in una data, in un'unità di misura o in un luogo.",
  "legal.terms.ai.responsible": "Sei tu a decidere quali app collegare e cosa chiedere loro, e sei responsabile del risultato. I percorsi e i punti di interesse che le tue app di IA aggiungono alla Suunto App sono sotto la tua responsabilità: controllali nella Suunto App prima di sincronizzarli con il tuo orologio o di usarli, ed elimina quelli che non vuoi. Se le tue app devono solo leggere, attiva la modalità sola lettura nella pagina <a href=\"/account\">Account Suunto</a>. Puoi revocare l'accesso di un'app in qualsiasi momento nella pagina <a href=\"/account/connections\">App collegate</a>.",

  "legal.terms.use.title": "Uso consentito",
  "legal.terms.use.lead": "Quando usi {app}, non devi:",
  "legal.terms.use.content": "aggiungere percorsi o punti di interesse che violano la legge o i diritti altrui",
  "legal.terms.use.law": "violare la legge, le condizioni di Suunto o i diritti altrui",
  "legal.terms.use.others": "accedere ad account o dati che non hai il diritto di usare",
  "legal.terms.use.harm": "sovraccaricare o attaccare il servizio o la Suunto Cloud API, o aggirarne i limiti o la sicurezza",
  "legal.terms.use.report": "Se trovi un problema di sicurezza, segnalalo a {email} invece di sfruttarlo.",

  "legal.terms.availability.title": "Gratuito e senza garanzie",
  "legal.terms.availability.text": "Il servizio è gratuito e fornito così com'è. Facciamo del nostro meglio per mantenerlo attivo e sicuro, ma non possiamo garantire che sia sempre disponibile, privo di errori o adatto al tuo scopo. Possiamo modificare, limitare o interrompere il servizio, o parti di esso, in qualsiasi momento. Se lo interrompiamo, cercheremo di annunciarlo in anticipo su questo sito.",

  "legal.terms.admin.title": "Cosa può fare l'amministratore",
  "legal.terms.admin.text": "L'amministratore può approvare o rifiutare le richieste di accesso, disattivare, riattivare ed eliminare account, reimpostare password, terminare i collegamenti delle app e modificare le impostazioni del server, ad esempio attivare la modalità sola lettura per tutti. L'amministratore lo fa, ad esempio, quando queste condizioni vengono violate, quando un account sembra finito nelle mani sbagliate, o per proteggere il servizio e i suoi utenti.",

  "legal.terms.end.title": "Smettere di usare il servizio",
  "legal.terms.end.text": "Puoi smettere in qualsiasi momento: elimina il tuo account nella pagina <a href=\"/account/security\">Sicurezza</a> e i tuoi dati verranno eliminati come descritto nell'<a href=\"/privacy\">informativa sulla privacy</a>. Possiamo sospendere o eliminare il tuo account se violi queste condizioni, o quando il servizio termina.",

  "legal.terms.liability.title": "Responsabilità",
  "legal.terms.liability.text": "Nei limiti consentiti dalla legge, {operator} non è responsabile di alcun danno causato dall'uso di {app} o dall'impossibilità di usarlo. Ciò include valori errati o mancanti, percorsi o punti di interesse sbagliati o pericolosi, decisioni sulla tua salute, sul tuo allenamento o sulla tua sicurezza, e dati persi. Questo non limita la responsabilità per dolo o colpa grave, né qualsiasi altra responsabilità che la legge non consente di escludere.",

  "legal.terms.privacy.title": "Privacy",
  "legal.terms.privacy.text": "L'<a href=\"/privacy\">informativa sulla privacy</a> spiega quali dati {app} memorizza, perché e per quanto tempo.",

  "legal.terms.changes.title": "Modifiche a queste condizioni",
  "legal.terms.changes.text": "Possiamo modificare queste condizioni, ad esempio quando cambia il servizio. La data in alto indica l'ultima modifica. Se continui a usare {app} dopo una modifica, si applicano le nuove condizioni. Se non le accetti, puoi eliminare il tuo account.",

  "legal.terms.law.title": "Diritto applicabile",
  "legal.terms.law.text": "Queste condizioni sono regolate dal diritto svizzero. Sono competenti i tribunali svizzeri, salvo diversa disposizione di legge imperativa. Se sei un consumatore, mantieni la protezione delle norme imperative del Paese in cui vivi.",

  "legal.terms.contact.title": "Contatti",
  "legal.terms.contact.text": "Domande su queste condizioni? Scrivi a {operator} all'indirizzo {email}.",
} satisfies Record<keyof typeof en, string>;

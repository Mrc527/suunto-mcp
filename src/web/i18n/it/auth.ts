import type en from "../en/auth.js";

/** Translations (it): auth. Every key of ../en/auth.ts, the same placeholders and markup. */
export default {
  "auth.field.email": "E-mail",
  "auth.field.password": "Password",

  "auth.signIn.title": "Accedi",
  "auth.signIn.intro": "Usa l'account che hai creato su questo server. Non è il tuo account Suunto.",
  "auth.signIn.button": "Accedi",
  "auth.signIn.noAccountRequest": "Non hai ancora un account? <a href=\"{url}\">Richiedi l'accesso</a>.",
  "auth.signIn.noAccountCreate": "Non hai ancora un account? <a href=\"{url}\">Creane uno</a>.",
  "auth.signIn.wrongCredentials": "L'e-mail o la password non sono corrette. Se hai richiesto l'accesso, la richiesta potrebbe essere ancora in attesa di approvazione.",
  "auth.signIn.disabled": "Questo account è disattivato.",

  "auth.signUp.closedTitle": "Registrazione",
  "auth.signUp.closedHeading": "Le registrazioni sono chiuse",
  "auth.signUp.closedText": "Chiedi un account all'amministratore di questo server.",

  "auth.signUp.requestTitle": "Richiedi l'accesso",
  "auth.signUp.createTitle": "Crea un account",
  "auth.signUp.introFirst": "Sei il primo utente, quindi questo account avrà il ruolo di amministratore.",
  "auth.signUp.introApproval": "Un amministratore esamina ogni richiesta. Potrai accedere quando la tua richiesta sarà approvata.",
  "auth.signUp.introOpen": "Crea un account su questo server. Subito dopo collegherai il tuo account Suunto.",
  "auth.signUp.emailHint": "Serve per accedere a questo server.",
  "auth.signUp.emailHintDomains": "Serve per accedere a questo server. Domini consentiti: {domains}.",
  "auth.signUp.passwordHint.one": "Almeno {n} carattere. Non usare qui la tua password Suunto.",
  "auth.signUp.passwordHint.other": "Almeno {n} caratteri. Non usare qui la tua password Suunto.",
  "auth.signUp.repeatPassword": "Ripeti la password",
  "auth.signUp.inviteCode": "Codice di invito",
  "auth.signUp.inviteHint": "Facoltativo. Con un codice valido il tuo account funziona subito.",
  "auth.signUp.note": "Messaggio per l'amministratore",
  "auth.signUp.noteHint": "Facoltativo. Chi sei e perché ti serve l'accesso.",
  "auth.signUp.consent": "Sono consapevole che questo server conserverà i token di accesso Suunto (crittografati, mai la mia password Suunto) e li userà per agire a mio nome, e che passerà i miei dati Suunto, compresi i dati sulla salute come frequenza cardiaca e sonno, alle app di IA che collego.",
  "auth.signUp.consentTerms": "Accetto le <a href=\"/terms\" target=\"_blank\" rel=\"noopener\">condizioni d'uso</a> e ho letto l'<a href=\"/privacy\" target=\"_blank\" rel=\"noopener\">informativa sulla privacy</a>.",
  "auth.signUp.sendRequest": "Invia richiesta",
  "auth.signUp.createAccount": "Crea account",
  "auth.signUp.alreadyRegistered": "Hai già un account? <a href=\"/login\">Accedi</a>.",

  // Password dimenticata: un'e-mail con un link per scegliere una nuova password
  "auth.signIn.forgot": "Hai dimenticato la password? <a href=\"/forgot-password\">Ricevi un link per e-mail</a>.",
  "auth.forgot.title": "Reimposta la password",
  "auth.forgot.intro": "Inserisci l'indirizzo con cui accedi. Se esiste un account, riceverà un'e-mail con un link per scegliere una nuova password.",
  "auth.forgot.button": "Invia link",
  "auth.forgot.noChannel": "Questo server non può inviare e-mail, quindi non è possibile inviare un link. Contatta il gestore di questo server.",
  "auth.forgotSent.title": "Controlla la tua posta",
  "auth.forgotSent.sent": "Se esiste un account per {email}, ha appena ricevuto un'e-mail con un link per scegliere una nuova password.",
  "auth.forgotSent.expires": "Il link è valido per un'ora.",
  "auth.forgotSent.spam": "Se non arriva nulla entro pochi minuti, controlla la cartella spam.",

  // La pagina del link
  "auth.reset.title": "Scegli una nuova password",
  "auth.reset.intro": "Scegli la nuova password per l'account a cui questo link appartiene. Sostituisce quella vecchia, e l'account viene disconnesso da tutti i browser e perde le app collegate.",
  "auth.reset.newPassword": "Nuova password",
  "auth.reset.repeatPassword": "Ripeti la nuova password",
  "auth.reset.button": "Salva la nuova password",
  "auth.reset.invalidTitle": "Questo link non è più valido",
  "auth.reset.invalidText": "I link di reimpostazione funzionano una sola volta e sono validi per un'ora. Richiedine uno nuovo.",
  "auth.reset.invalidButton": "Richiedi un nuovo link",

  "auth.requestSent.title": "Richiesta inviata",
  "auth.requestSent.thanks": "Grazie. Un amministratore esaminerà la tua richiesta.",
  "auth.requestSent.noEmail": "Non riceverai alcuna e-mail: ricontrolla più tardi o chiedi all'amministratore.",
  "auth.requestSent.email": "Quando la tua richiesta sarà approvata, riceverai un'e-mail con i passi successivi.",
  "auth.requestSent.signInLater": "Quando la richiesta sarà approvata, accedi con la tua e-mail e la tua password. Se avevi già inviato una richiesta per questo indirizzo, vale solo la prima: usa la password che avevi scelto allora.",
  "auth.requestSent.expiry": "Le richieste senza risposta vengono eliminate dopo 30 giorni. A quel punto potrai inviarne una nuova.",
  "auth.requestSent.goToSignIn": "Vai all'accesso",

  "auth.password.tooShort.one": "Usa almeno {n} carattere.",
  "auth.password.tooShort.other": "Usa almeno {n} caratteri.",
  "auth.password.tooLong": "La password è troppo lunga.",

  "auth.error.formExpired": "Il modulo è scaduto. Riprova.",
  "auth.error.invalidEmail": "Inserisci un indirizzo e-mail valido.",
  "auth.error.domainNotAllowed": "Possono registrarsi solo indirizzi e-mail di {domains}.",
  "auth.error.passwordsDiffer": "Le password non corrispondono.",
  "auth.error.consent": "Seleziona la casella per confermare.",
  "auth.error.inviteInvalid": "Questo codice di invito non è valido o è già stato usato.",
  "auth.error.tooManyOpenRequests": "Al momento ci sono troppe richieste aperte. Riprova più tardi.",
  "auth.error.accountExists": "Esiste già un account con questa e-mail.",

  "auth.error.tooManyAttempts": "Troppi tentativi. Riprova tra qualche minuto.",
  "auth.error.tooManyRequestsToday": "Oggi hai già inviato diverse richieste. Attendi una risposta dall'amministratore.",
} satisfies Record<keyof typeof en, string>;

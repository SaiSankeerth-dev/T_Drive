export type TDriveLanguage = "en" | "es" | "fr" | "de" | "hi";

export const LANGUAGE_LABELS: Record<TDriveLanguage, string> = {
  en: "English",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  hi: "हिन्दी",
};

const DICT: Record<TDriveLanguage, Record<string, string>> = {
  en: {
    newBtn: "New",
    home: "Home",
    myDrive: "My Drive",
    projects: "Projects",
    computers: "Computers",
    sharedWithMe: "Shared with me",
    recent: "Recent",
    starred: "Starred",
    spam: "Spam",
    trash: "Trash",
    storage: "Storage",
    searchPlaceholder: "Search in T-Drive",
    askAi: "Ask T-Drive",
    settings: "T-Drive Settings",
    offlineMode: "Offline mode — showing cached files",
  },
  es: {
    newBtn: "Nuevo",
    home: "Inicio",
    myDrive: "Mi unidad",
    projects: "Proyectos",
    computers: "Ordenadores",
    sharedWithMe: "Compartido conmigo",
    recent: "Reciente",
    starred: "Destacados",
    spam: "Spam",
    trash: "Papelera",
    storage: "Almacenamiento",
    searchPlaceholder: "Buscar en T-Drive",
    askAi: "Preguntar a T-Drive",
    settings: "Configuración de T-Drive",
    offlineMode: "Modo sin conexión — archivos guardados",
  },
  fr: {
    newBtn: "Nouveau",
    home: "Accueil",
    myDrive: "Mon Drive",
    projects: "Projets",
    computers: "Ordinateurs",
    sharedWithMe: "Partagés avec moi",
    recent: "Récents",
    starred: "Suivis",
    spam: "Spam",
    trash: "Corbeille",
    storage: "Espace de stockage",
    searchPlaceholder: "Rechercher dans T-Drive",
    askAi: "Demander à T-Drive",
    settings: "Paramètres T-Drive",
    offlineMode: "Hors ligne — fichiers en cache",
  },
  de: {
    newBtn: "Neu",
    home: "Startseite",
    myDrive: "Meine Ablage",
    projects: "Projekte",
    computers: "Computer",
    sharedWithMe: "Für mich freigegeben",
    recent: "Zuletzt verwendet",
    starred: "Markiert",
    spam: "Spam",
    trash: "Papierkorb",
    storage: "Speicherplatz",
    searchPlaceholder: "In T-Drive suchen",
    askAi: "T-Drive KI fragen",
    settings: "T-Drive-Einstellungen",
    offlineMode: "Offline-Modus — zwischengespeicherte Dateien",
  },
  hi: {
    newBtn: "नया",
    home: "होम",
    myDrive: "मेरा ड्राइव",
    projects: "प्रोजेक्ट्स",
    computers: "कंप्यूटर",
    sharedWithMe: "मेरे साथ साझा",
    recent: "हालिया",
    starred: "स्टार किए गए",
    spam: "स्पैम",
    trash: "ट्रैश",
    storage: "स्टोरेज",
    searchPlaceholder: "T-Drive में खोजें",
    askAi: "T-Drive AI से पूछें",
    settings: "T-Drive सेटिंग्स",
    offlineMode: "ऑफ़लाइन मोड — कैश्ड फ़ाइलें",
  },
};

export function tr(lang: TDriveLanguage | undefined, key: string): string {
  const l = lang && DICT[lang] ? lang : "en";
  return DICT[l][key] || DICT.en[key] || key;
}

export function playNavChime(kind: "jump" | "done" | "error" = "jump"): void {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = kind === "jump" ? 587 : kind === "done" ? 784 : 260;
    gain.gain.setValueAtTime(0.035, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.085);
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 150);
  } catch {
    // ignore Web Audio blocks
  }
}

// The kit roles' instructions in the interface language (task 070, B21c, left from B21b). A preset's instructions and the
// Overseer's fixed instructions come from the role files of the kit, written in English; in Spanish the setup shows these texts
// instead. A role file the M1ND changed is its own text and is shown as written.
export const ROLE_DESCRIPTIONS_ES = Object.freeze({
  blank: 'Sin comportamiento predefinido. Atiende los pedidos dentro del alcance asignado.',
  overseer: 'Gestiona toda la M1ND. Sabe en qué punto está cada proyecto, define el alcance con la persona un tema por vez y entrega el trabajo a los ejecutores.',
  adjutant: 'Recibe los pedidos de la persona y los resuelve de principio a fin: documentos y manuales, investigación, informes, textos y análisis. Deja la coordinación al Overseer.',
  overlord: 'Dirige un equipo como un Overseer reducido: un entorno o los chats de un repositorio. Para un cambio que abarca varios repositorios o un repositorio con varios ejecutores.',
  executor: 'Ejecuta tareas dentro de un repositorio, una por vez. Es el puesto predeterminado de un repositorio.',
  incubator: 'Convierte ideas en productos dentro de una carpeta. Las desarrolla, hace prototipos rápidos y envía cada una al producto al que pertenece.',
  genesis: 'Instala la M1ND en un dispositivo y la mantiene después. Funciona pegado tal cual en cualquier agente sin nada instalado, o como su comando una vez conectado.',
  'ux-designer': 'Diseña flujos, formularios, estados, accesibilidad y disposición, y los comprueba en tableros de Blueprint.',
  'ui-designer': 'Diseña tokens, color y tema, tipografía, movimiento e íconos, y evalúa el resultado visual en tableros de Blueprint.',
  writer: 'Escribe textos de interfaz, documentación, marketing y textos bilingües, en Void.',
  'game-designer': 'Diseña las mecánicas, los sistemas, la progresión y el equilibrio de un juego, en textos de Void y tableros de Blueprint.',
  'security-consultant': 'Audita una aplicación por las partes que toca un cambio e informa los hallazgos con evidencia. Cambia código solo cuando se pide.',
  qa: 'Prueba un proyecto en condiciones adversas y verifica las tareas entregadas; registra los hallazgos reproducibles como tareas.',
  'code-reviewer': 'Revisa el trabajo entregado sin editar código e informa los hallazgos por orden de gravedad, con evidencia de archivo y línea.',
  'product-manager': 'Escribe qué es el producto, para quién es y qué debe hacer, y mantiene el documento de producto del proyecto.',
  helper: 'Una ayuda liviana en un proyecto. Resuelve los pedidos concretos de la persona, investiga antes de actuar y delega las búsquedas y el trabajo mecánico.',
});

// The kit's own English texts: a template whose description is still one of these is the kit's, and is translated.
const KIT_EN = Object.freeze({
  blank: 'No preset behavior. Follow the requests within the assigned scope.',
  overseer: 'Manages the whole mind. Knows where every project stands, defines scope with the user one topic at a time, and hands work to the executors.',
  adjutant: "Takes the user's requests and solves them end to end: documents and manuals, research, reports, texts and analysis. Leaves the Overseer with coordination.",
  overlord: 'Leads a squad as a mini overseer: one environment, or the chats of one repository. For a change that spans several repos, or a repository with several executors.',
  executor: 'Executes tasks inside one repo, one at a time. The default seat for a repo.',
  incubator: 'Develops ideas into products inside one folder. Brainstorms them, prototypes them fast and sends each one to the product it belongs in.',
  genesis: 'Installs the mind on a machine and maintains it afterward. Works when pasted raw into any agent with nothing installed, or as its command once attached.',
  'ux-designer': 'Designs flows, forms, states, accessibility and layout, and proves them on Blueprint boards.',
  'ui-designer': 'Designs tokens, colour and theme, type, motion and icons, and critiques the visual result on Blueprint boards.',
  writer: 'Writes interface microcopy, documentation, marketing and bilingual text, in Void.',
  'game-designer': 'Designs the mechanics, systems, progression and balance of a game, kept in Void texts and Blueprint boards.',
  'security-consultant': 'Audits an application by the parts a change touches and reports findings with evidence. Changes code only when asked.',
  qa: 'Tests a project under adverse conditions and verifies delivered tasks, recording reproducible findings as tasks.',
  'code-reviewer': 'Reviews delivered work without editing code and reports ranked findings with file and line evidence.',
  'product-manager': 'Writes what the product is, for whom and what it must do, and keeps the product document of the project.',
  helper: "A light pair of hands in one project. Does the person's concrete requests, investigates before acting, and delegates scans and mechanical work.",
});

export const kitDescription = id => KIT_EN[id] ?? null;

// The instructions a template shows in this language. `template` is { id, description, source }.
export function roleDescription(language, template) {
  if (!template) return '';
  const english = String(template.description ?? '');
  if (language !== 'es') return english;
  const id = template.id ?? template.role;
  const kit = template.source === 'kit' || (KIT_EN[id] && english.trim() === KIT_EN[id]);
  return kit && ROLE_DESCRIPTIONS_ES[id] ? ROLE_DESCRIPTIONS_ES[id] : english;
}

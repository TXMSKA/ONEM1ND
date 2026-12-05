// The title of a protocol as a person reads it (boards 7-7a, 9-1c to 9-2b: "Interface", "Data", "Mobile"). A protocol file has a name only (`files.md`: kebab-case, the file's own name), so the app
// keeps a title in each language for the protocols ONEM1ND ships, the 42 of the knowledge modules. Any other protocol (the person's own, a project's) shows its name made readable. The agent and
// the records keep the name; only the screen uses the title.
const TITLES = {
  // copy
  'bilingual-copy': ['Bilingual copy', 'Textos bilingües'], 'claim-check': ['Claim check', 'Verificación de afirmaciones'], 'copy-verification': ['Copy check', 'Revisión de textos'],
  'rewrite-boundary': ['Rewrite limits', 'Límites de reescritura'], 'surface-copy': ['Screen copy', 'Textos de pantalla'], 'tell-removal': ['AI traces', 'Rastros de IA'],
  'voice-specification': ['Voice', 'Voz'],
  // design
  'accessibility': ['Accessibility', 'Accesibilidad'], 'assets-and-media': ['Media', 'Medios'], 'colour-and-theming': ['Colour', 'Color'],
  'composition-and-layout': ['Layout', 'Composición'], 'design-specificity': ['Distinct design', 'Diseño propio'], 'device-reach': ['Device reach', 'Alcance de dispositivos'],
  'forms-and-inputs': ['Forms', 'Formularios'], 'hierarchy-and-type': ['Typography', 'Tipografía'], 'interface-states': ['Interface states', 'Estados de interfaz'],
  'light-theme': ['Light theme', 'Tema claro'], 'motion': ['Motion', 'Movimiento'], 'responsive-behaviour': ['Responsive design', 'Diseño adaptable'],
  'theme-direction': ['Theme direction', 'Dirección del tema'], 'visual-critique': ['Visual review', 'Revisión visual'],
  // product
  'product-requirements': ['Product requirements', 'Requisitos del producto'], 'requirement-acceptance': ['Requirement acceptance', 'Aceptación de requisitos'],
  // security
  'access-control': ['Access control', 'Control de acceso'], 'authentication-and-session': ['Authentication', 'Autenticación'], 'business-logic': ['Business logic', 'Lógica de negocio'],
  'client-side': ['Client side', 'Lado del cliente'], 'cross-site-requests': ['Cross-site requests', 'Solicitudes entre sitios'], 'data-store': ['Data store', 'Almacén de datos'],
  'deployment-surface': ['Deployment', 'Despliegue'], 'file-upload': ['File upload', 'Carga de archivos'], 'headers-and-transport': ['Headers', 'Cabeceras'],
  'injection-and-output': ['Injection', 'Inyección'], 'logging-and-errors': ['Logging', 'Registros'], 'model-exposure': ['Model exposure', 'Exposición del modelo'],
  'outbound-requests': ['Outbound requests', 'Solicitudes salientes'], 'payments-and-webhooks': ['Payments', 'Pagos'], 'personal-data': ['Personal data', 'Datos personales'],
  'resource-limits': ['Resource limits', 'Límites de recursos'], 'secrets': ['Secrets', 'Secretos'], 'supply-chain': ['Supply chain', 'Cadena de suministro'], 'version-floor': ['Version floor', 'Versión mínima'],
};
export const PROTOCOL_TITLES = Object.freeze(Object.fromEntries(Object.entries(TITLES).map(([name, [en, es]]) => [name, Object.freeze({ en, es })])));

// "my-own-check" becomes "My own check", the same in both languages.
export const readableName = name => { const words = String(name ?? '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim(); return words.charAt(0).toLocaleUpperCase() + words.slice(1); };
export function protocolTitle(name, language = 'en') {
  const known = Object.hasOwn(PROTOCOL_TITLES, name) ? PROTOCOL_TITLES[name] : null;
  return known ? known[language === 'es' ? 'es' : 'en'] : readableName(name);
}

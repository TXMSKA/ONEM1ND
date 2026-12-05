export const START_COPY=Object.freeze({
  newConversation:['New conversation','Nueva conversación'],draftTitle:['New conversation','Conversación nueva'],blank:['Blank','Vacío'],worksIn:['Works in','Trabaja en'],
  sameAsOverseer:['As Overseer, {agent}','Como Overseer, {agent}'],
  overseerAgentTitle:['Agent for the Overseer','Agente del Overseer'],
  overseerAgentHint:['The Overseer answers through one of the agents found on this device. It can be changed later in Settings.','El Overseer responde a través de uno de los agentes encontrados en este dispositivo. Se puede cambiar más adelante en Ajustes.'],
  signedInAs:['Signed in as {name}','Sesión iniciada como {name}'],notSignedIn:['Not signed in','Sin sesión iniciada'],
  signedIn:['Signed in','Sesión iniciada'],lyraUnavailable:['Not available on this device','No disponible en este dispositivo'],lyraPending:['Pending','Pendiente'],lyraRevoked:['Revoked','Revocado'],
  noAgentsFound:['No agent was found on this device. Connect one to start the Overseer.','No se encontró ningún agente en este dispositivo. Se debe conectar uno para iniciar el Overseer.'],
  startHeld:['The choice is saved on this device. The Overseer is created once it is clear whether this device joins an existing M1ND.','La elección se guarda en este dispositivo. El Overseer se crea cuando se sepa si este dispositivo se une a una M1ND existente.'],
  overseerGreeting:['Ready. Requests are written here and the result appears on the canvas.','Listo. Las solicitudes se escriben aquí y el resultado aparece en el lienzo.'],
  offerBack:['Back','Volver'],offerStale:['This offer is out of date. The list was refreshed.','Esta oferta ya no está vigente. Se actualizó la lista.'],
  offerFailed:['The answer was not saved.','No se guardó la respuesta.'],startFailed:['The Overseer was not started.','No se inició el Overseer.'],
  repositoryAddedOne:['1 repository added','Se agregó 1 repositorio'],repositoryAddedMany:['{count} repositories added','Se agregaron {count} repositorios'],
  accountAdded:['Account {name} added','Cuenta {name} agregada'],accountSkipped:['Account skipped','Cuenta omitida'],
  offerChosen:['{count} of {total} selected','{count} de {total} seleccionados'],
  start:['Start','Iniciar'],notStarted:['Not started','Sin iniciar'],
  overseerReady:['Ready. Requests are written here and the result appears on the canvas.','Listo. Los pedidos se escriben aquí y el resultado aparece en el lienzo.'],
  repositoriesOffer:['{count} repositories were found on this device, in {folders}.','Se encontraron {count} repositorios en este dispositivo, en {folders}.'],
  repositoryOfferOne:['1 repository was found on this device, in {folders}.','Se encontró 1 repositorio en este dispositivo, en {folders}.'],
  offerFolderOne:['1 folder','1 carpeta'],offerFolders:['{count} folders','{count} carpetas'],
  repoFoundOne:['1 repository found on this device','1 repositorio encontrado en este dispositivo'],
  addRepositoryOne:['Add repository','Agregar repositorio'],addAllRepositories:['Add all {count}','Agregar los {count}'],chooseRepositories:['Choose','Elegir'],
  clusters:['Clusters','Clústeres'],newCluster:['New project','Proyecto nuevo'],name:['Name','Nombre'],linkedTo:['Linked to','Vinculado a'],
  repository:['Repository','Repositorio'],folder:['Folder','Carpeta'],browse:['Browse','Examinar'],noFolderYet:['No folder yet','Sin carpeta todavía'],folderEmpty:['The folder is empty.','La carpeta está vacía.'],nothing:['Nothing','Nada'],noLink:['No link','Sin vínculo'],
  nothingSelected:['Nothing selected','Sin selección'],selectHint:['Select a cluster or an agent.','Seleccionar un clúster o agente.'],
  nothingHere:['Nothing here yet','Sin elementos todavía'],emptyHint:['Everything starts empty. Clusters and agents are added when you need them.','Todo empieza vacío. Los clústeres y agentes se agregan cuando se necesitan.'],
  noClusters:['No clusters yet. A cluster groups agents, and may be linked to a repository or a folder.','Todavía no hay clústeres. Un clúster agrupa agentes y puede vincularse a un repositorio o carpeta.'],
  newClusterHint:['A project is a folder with its agents.','Un proyecto es una carpeta con sus agentes.'],
  unlinkedHint:['With nothing linked, its agents can talk and plan but cannot write files. A folder can be linked later.','Sin vínculo, los agentes pueden conversar y planificar, pero no escribir archivos. Se puede vincular una carpeta después.'],
  noLinkBody:['No repository or folder: its agents can talk and plan, but have nowhere to write.','Sin repositorio ni carpeta: los agentes pueden conversar y planificar, pero no tienen un lugar para escribir.'],
  linkFolder:['Folder','Carpeta'],clusterCreated:['Project {name} created','Proyecto {name} creado'],undo:['Undo','Deshacer'],
  reposFound:['{count} repositories found on this device','{count} repositorios encontrados en este dispositivo'],
  repoLocation:['It is in {folders}.','Se encuentra en {folders}.'],
  reposLocation:['They sit in {folders}.','Se encuentran en {folders}.'],
  reposHint:['Each folder becomes a cluster, with its repositories as clusters inside it. Nothing is imported until you say so, and nothing in them changes.','Cada carpeta se convierte en un clúster, con sus repositorios como clústeres internos. No se importa nada hasta confirmarlo, y su contenido no se modifica.'],
  filter:['Filter repositories','Filtrar repositorios'],worktreesHint:['Worktrees show inside their repository, not as repositories of their own.','Los worktrees aparecen dentro de su repositorio, sin convertirse en repositorios separados.'],
  repositoryOne:['1 repository','1 repositorio'],repositoryMany:['{count} repositories','{count} repositorios'],more:['{count} more','{count} más'],
  notNow:['Not now','Ahora no'],import:['Import {count}','Importar {count}'],menuOverseer:['Overseer','Overseer'],createOverseer:['Overseer','Overseer'],setUpService:['Set up {name}','Configurar {name}'],
  overseerHint:['It watches over every cluster: it answers what is going on and hands work to each cluster’s lead. It runs only when you write to it.','Supervisa todos los clústeres: informa su estado y deriva el trabajo al responsable de cada uno. Solo se ejecuta al recibir un mensaje.'],
  external:['External agent','Agente externo'],
  local:['Local model','Modelo local'],
  runsIn:['Runs in','Se ejecuta en'],fresh:['Fresh start','Desde cero'],
  
  later:['Later','Más tarde'],create:['Create','Crear'],cancel:['Cancel','Cancelar'],above:['Above every cluster','Por encima de todos los clústeres'],
  inside:['Zoomed in on {name}, {count} repositories; zoom out to see every project again','Vista de {name}, {count} repositorios; alejar para volver a ver todos los proyectos'],
  drag:['Drag the empty space to move around; drag a project title to move the project; Shift and drag to select','Arrastrar el espacio vacío para desplazarse; arrastrar el título de un proyecto para moverlo; Mayús y arrastrar para seleccionar'],
  menuLabel:['Actions for {name}','Acciones de {name}'],menuOpen:['Open','Abrir'],menuRename:['Rename','Renombrar'],menuRemove:['Take out','Sacar'],menuRemoveLink:["Unlink","Desvincular"],menuDelete:['Delete','Eliminar'],
  renameCluster:['Rename project','Renombrar proyecto'],
  menuOpenChat:["Open","Abrir"],menuConnect:["Connect","Conectar"],menuMove:["Move","Mover"],menuNewAgent:["Add agent","Agregar agente"],menuNewAgentFull:['Add agent here','Agregar agente aquí'],reportsToLead:['It reports to {name}.','Reporta a {name}.'],
  mapMenuLabel:['Map actions','Acciones del Mapa'],menuNewAgentMap:["Agent","Agente"],menuNewAgentMapFull:['New agent','Nuevo agente'],menuNewCluster:["Project","Proyecto"],menuNewClusterFull:['New project','Proyecto nuevo'],menuFit:["Fit","Ajustar"],
  dropMenuLabel:['New agent reporting to {name}','Nuevo agente que reporta a {name}'],menuNewOverlordFull:['New Overlord','Nuevo Overlord'],menuNewExecutorFull:['New Executor','Nuevo Executor'],menuNewCustomFull:['Custom agent','Agente personalizado'],menuNewOverlord:['Overlord','Overlord'],menuNewExecutor:['Executor','Executor'],menuNewCustom:['Custom','Personalizado'],
  menuNeedsCluster:["Project","Proyecto"],menuNeedsClusterFull:['Create a project first','Primero crear un proyecto'],noLeadTitle:['No lead to connect','No hay un líder para conectar'],noLeadBody:['No other agent can lead {name}. A new agent that reports to it can be created from its menu.','Ningún otro agente puede liderar a {name}. Desde su menú se puede crear un agente nuevo que le reporte.'],menuNewReport:["Subagent","Subagente"],menuNewReportFull:['New agent reporting here...','Nuevo agente que reporte aquí...'],
  menuCollapse:['Fold','Plegar'],menuExpand:['Unfold','Desplegar'],moveTitle:['Move {name}','Mover {name}'],moveTo:['Project','Proyecto'],
  detachTitle:['Take {name} out of {cluster}?','¿Sacar a {name} de {cluster}?'],detachBody:['The agent stays in the chat list with its chat. It leaves the Map until it is moved to a project.','El agente sigue en la lista de chats con su chat. Deja de verse en el Mapa hasta que se lo mueva a un proyecto.'],
  detachConfirm:['Take out','Sacar'],detached:['{name} left {cluster}','{name} salió de {cluster}'],
  changedOne:['1 file changed, not committed','1 archivo modificado, sin commit'],changedMany:['{count} files changed, not committed','{count} archivos modificados, sin commit'],
  changes:['Changes','Cambios'],editorAction:['Open editor','Abrir editor'],openEditor:['Open','Abrir'],
  cluster:['Cluster','Clúster'],agents:['Agents','Agentes'],kind:['Kind','Tipo'],path:['Path','Ruta'],repositories:['Repositories','Repositorios'],branch:['Branch','Rama'],
  notLinked:['Not linked','Sin vínculo'],notOnMachine:['Not on this device','No está en este dispositivo'],onBranch:['branch {branch}','rama {branch}'],
  agentsNone:['no agents','sin agentes'],agentOne:['1 agent','1 agente'],agentMany:['{count} agents','{count} agentes'],
  noAgentsFolder:['No agents yet. An Overlord here plans for the {count} repositories; an Executor works in one.','Todavía no hay agentes. Un Overlord planifica para los {count} repositorios; un Executor trabaja en uno.'],
  noAgentsFolderOne:['No agents yet. An Overlord here plans for the repository; an Executor works in it.','Todavía no hay agentes. Un Overlord planifica para el repositorio; un Executor trabaja en él.'],
  noAgentsHere:['No agents yet. An Executor works here.','Todavía no hay agentes. Un Executor trabaja aquí.'],
  notAnswering:['{machine} is not answering','{machine} no responde'],notAnsweringBody:['{agent} runs there; it starts when {machine} is back.','{agent} se ejecuta allí; se inicia cuando {machine} vuelva.'],
  sessionOn:['Session on {machine}','Sesión en {machine}'],sessionRunning:['Running','En ejecución'],sessionUnavailable:['Unavailable','No disponible'],
  newAgent:['New agent','Nuevo agente'],newAgentIn:['New agent in {name}','Nuevo agente en {name}'],executor:['Executor','Executor'],overlord:['Overlord','Overlord'],
  agentScope:['It writes only in {name}’s repository. Its name and device are set for you and can be changed later.','Solo se escribe en el repositorio de {name}. El nombre y el dispositivo se asignan automáticamente y pueden cambiarse después.'],
  accountOfferTitle:['Another {client} account was found','Se encontró otra cuenta de {client}'],
  accountOfferBody:['The folder {folder} holds a sign-in. Add it as an account?','La carpeta {folder} contiene un inicio de sesión. ¿Agregarla como cuenta?'],
  accountOfferName:['Account name','Nombre de la cuenta'],accountOfferSkip:['Skip','Omitir'],accountOfferAdd:['Add account','Agregar cuenta'],
  accountLabelTaken:['An account with that name already exists. Choose another name.','Ya existe una cuenta con ese nombre. Elegir otro nombre.'],
  agent:['Agent','Agente'],account:['Account','Cuenta'],accountDefault:['Default account','Cuenta predeterminada'],model:['Model','Modelo'],effort:['Effort','Esfuerzo'],mode:['Mode','Modo'],defaultChoice:['Make default','Predeterminado'],
  quota:['{label}: {percent}% left','{label}: queda el {percent}%'],quotaUnknown:['Quota unavailable','Cuota no disponible'],
  localQuota:['On this device, no quota','En este dispositivo, sin cuota'],
  low:['Low','Bajo'],medium:['Medium','Medio'],high:['High','Alto'],max:['Max','Máximo'],xhigh:['Extra high','Muy alto'],fast:['Fast','Rápido'],normal:['Normal','Normal'],thinking:['Thinking','Razonamiento'],
  clientCodex:['OpenAI','OpenAI'],clientClaude:['Claude','Claude'],clientCursor:['Cursor','Cursor'],clientLyra:['Lyra','Lyra'],
  
  leads:['{lead} leads {members}','{lead} coordina a {members}'],messageCluster:['Message {name}','Enviar un mensaje a {name}'],goesToLead:['Goes to the cluster’s lead','Se envía al responsable del clúster'],
  choosePlanner:['Choose','Elegir'],plan:['Plan: {title}','Plan: {title}'],startPlan:['Start plan','Iniciar plan'],run:['Run','Ejecutar'],edit:['Edit','Editar'],
  commitsHint:['Each task is committed on {branch}','Cada tarea se guarda con un commit en {branch}'],
  stop:['Stop','Detener'],stopStep:['Stop','Detener'],retryTask:['Retry','Reintentar'],retry:['Retry','Reintentar'],
  noStart:['{agent} did not confirm its start within 3 minutes. Its changes are kept; {lead} was told first.','{agent} no confirmó el inicio en 3 minutos. Se conservan los cambios; se avisó primero a {lead}.'],
  stalled:['{agent} has shown no progress for {minutes} minutes. Its changes are kept; {lead} was told first.','{agent} no mostró avances durante {minutes} minutos. Se conservan los cambios; se avisó primero a {lead}.'],
  unreadProblem:['{agent} has not read the message for 10 minutes. No answer is assumed; {lead} was told first.','{agent} no leyó el mensaje durante 10 minutos. No se supone una respuesta; se avisó primero a {lead}.'],
  budget:['{used} of {base} messages','{used} de {base} mensajes'],extra:['{count} more agreed: {reason}','{count} mensajes adicionales acordados: {reason}'],
  extension:['{count} more messages for task {task}','{count} mensajes adicionales para la tarea {task}'],approve:['Approve','Aprobar'],deny:['Deny','Denegar'],
  context:['Context','Contexto'],contextFull:['{percent}% full','{percent}% utilizado'],contextEstimated:['Input budget {percent}% used, estimated','Presupuesto de entrada al {percent}%, estimado'],
  contextUnknown:['Context usage unavailable','Uso del contexto no disponible'],contextNotice:['My context is {percent}% full','El contexto está al {percent}%'],
  contextHint:['Answers get slower and less precise from here. Compact keeps a summary of this conversation; Clear starts empty and reads the M1ND again.','Las respuestas pueden ser más lentas y menos precisas. Compactar conserva un resumen de esta conversación; Limpiar inicia un contexto vacío y vuelve a leer la M1ND.'],
  compact:['Compact','Compactar'],clear:['Clear','Limpiar'],close:['Close','Cerrar'],freshStatus:['Starts fresh every session','Cada sesión empieza desde cero'],
  chat:['Chat','Chat'],work:['Work','Trabajo'],details:['Details','Detalles'],detailsRun:['Run','Ejecución'],detailsAgent:['Agent','Agente'],detailsSession:['Session','Sesión'],detailsTasks:['Tasks','Tareas'],detailsWaiting:['Waiting','En espera'],startedWith:['Started with','Contexto inicial'],startedSummary:['{role} of {cluster}, the M1ND, and the task {task}','{role} de {cluster}, la M1ND y la tarea {task}'],
  everyCluster:['every cluster','todos los clústeres'],startedNoTask:['{role} of {cluster} and the M1ND','{role} de {cluster} y la M1ND'],
  startedNoCluster:['{role}, the M1ND, and the task {task}','{role}, la M1ND y la tarea {task}'],startedBare:['{role} and the M1ND','{role} y la M1ND'],
  workHint:['What the session is doing, step by step. Nothing here is a message.','Actividad de la sesión, paso a paso. Estos registros no son mensajes.'],
  transcriptTitle:['Full transcript','Transcripción completa'],transcript:['Transcript','Transcripción'],transcriptHint:['The full transcript opens from More','La transcripción completa se abre desde Más'],moreMenu:['More','Más'],
  readsNext:['It reads your message at its next step','El mensaje se lee en el siguiente paso'],unread:['{count} unread','{count} sin leer'],minutes:['{count} min','{count} min'],
  tests:['Running the tests','Ejecutando las pruebas'],build:['Running the build','Ejecutando la compilación'],editStep:['Editing files','Editando archivos'],planStep:['Checking the plan','Revisando el plan'],
  review:['Reviewing the task','Revisando la tarea'],workStep:['Working on the task','Trabajando en la tarea'],confirmed:['Confirmed its start','Inicio confirmado'],
  reported:['Task reported','Informe de la tarea recibido'],exited:['Process ended','Proceso finalizado'],cleaned:['Owned leftovers closed','Procesos restantes propios cerrados'],
  pending:['Pending','Pendiente'],busy:['In progress','En curso'],done:['Done','Finalizado'],stuck:['Needs attention','Requiere atención'],failed:['Failed','Falló'],
  removeLink:['Remove link','Quitar vínculo'],removeHint:['The link leaves the cluster list. Files and work stay. Undo is available for 10 s.','El vínculo se quita de la lista de clústeres. Se conservan los archivos y el trabajo. Deshacer está disponible durante 10 s.'],
  loadingFolder:['Reading the folder','Leyendo la carpeta'],folderNotHere:['This folder is not set up on this device.','Esta carpeta no está configurada en este dispositivo.'],
  runsInNone:['Not chosen yet','Sin elegir'],startNeedsRunsIn:['Choose where this agent runs before starting it.','Elegir dónde se ejecuta este agente antes de iniciarlo.'],chooseRunsIn:['Choose','Elegir'],
  unavailable:['This action is unavailable for the current connection. Work is kept.','Esta acción no está disponible con la conexión actual. Se conserva el trabajo.'],
  noConnectedAgent:['No agent is connected on this device.','No hay ningún agente conectado en este dispositivo.'],connectAgent:['Continue setup','Completar'],
  working:['Working','Procesando'],
  folderScope:['It writes only in the linked folder. Its name and device are set automatically.','Solo se escribe en la carpeta vinculada. El nombre y el dispositivo se asignan automáticamente.'],
  unlinkedScope:['It can talk and plan; a file write requires permission until a folder is linked.','Se puede conversar y planificar; escribir un archivo requiere permiso hasta vincular una carpeta.'],
  scopeUnavailable:['This connection cannot enforce the selected write scope.','Esta conexión no puede aplicar el ámbito de escritura seleccionado.'],
  addTask:['Add task','Agregar tarea'],fromVoid:['From a Void text','Desde un texto de Void'],
  noTasksYet:['No tasks yet: write the first one, or take them from a Void text.','Todavía no hay tareas: escribir la primera o tomarlas de un texto de Void.'],
  noVoidTexts:['There are no Void texts yet.','Todavía no hay textos de Void.'],tasksTruncated:['Only the first 50 items were taken.','Solo se tomaron los primeros 50 elementos.'],
  supervisedWarning:['ONEM1ND cannot confine this agent on Windows. Inside its folders it works without asking; outside them, in the M1ND or with Git it asks.','ONEM1ND no puede confinar a este agente en Windows. Dentro de sus carpetas trabaja sin consultar; fuera de ellas, en la M1ND o con Git consulta.'],
  automaticLabel:['Ask first','Preguntar antes'],workAutomatically:['Ask first: it asks before every file change and command, inside its folders too.','Preguntar antes: consulta antes de cada cambio de archivos y de cada comando, también dentro de sus carpetas.'],
  asksFirst:['Asks first','Consulta antes'],automaticNotConfined:['Works in its folders, not confined','Trabaja en sus carpetas, sin confinamiento'],
  automaticPermission:['Asks first in {client}','Consulta antes en {client}'],
  automaticRevokeHint:['Revoking lets the agent work inside its folders without asking, also in a session that is already running.','Al revocarlo, el agente trabaja dentro de sus carpetas sin consultar, también en una sesión en ejecución.'],
  stepStopped:['The step was stopped. The session stays open.','El paso se detuvo. La sesión sigue abierta.'],stepIdle:['Nothing was running, so there was no step to stop.','No había nada en ejecución, por lo que no había ningún paso que detener.'],
  stepNotStopped:['The agent did not confirm that the step stopped. It may still be working.','El agente no confirmó que el paso se detuviera. Puede seguir trabajando.'],stoppingStep:['Stopping','Deteniendo'],
  role:['Role','Rol'],
  mapConversation:['Conversation','Conversación'],mapNote:['Note','Nota'],mapPaste:['Paste','Pegar'],mapFit:['Fit','Ajustar'],mapMenu:['Map','Mapa'],
  mapSelectedOne:['1 selected','1 seleccionado'],mapSelected:['{count} selected','{count} seleccionados'],mapMessage:['Message','Mensaje'],mapMove:['Move','Mover'],mapDelete:['Delete','Eliminar'],mapSelection:['Selection','Selección'],
  mapAddAgent:['Add agent','Agregar agente'],mapLead:['Lead','Líder'],mapReportsTo:['Reports to','Reporta a'],mapArriving:['Arriving','Llegando'],mapWireRemoved:['{lead} no longer leads {name}.','{lead} ya no lidera a {name}.'],mapProjectAgents:['{count} agents','{count} agentes'],mapProjectAgentOne:['1 agent','1 agente'],mapProjectRepositories:['{count} repositories','{count} repositorios'],mapProjectRepositoryOne:['1 repository','1 repositorio'],mapNoFolder:['No folder','Sin carpeta'],mapProjectActions:['Actions for {name}','Acciones de {name}'],mapRenameProject:['Rename project','Renombrar proyecto'],
  uxDesigner:['UX designer','Diseñador UX'],uiDesigner:['UI designer','Diseñador UI'],writer:['Writer','Redactor'],gameDesigner:['Game designer','Diseñador de videojuegos'],
  securityConsultant:['Security consultant','Consultor de ciberseguridad'],qa:['QA','Control de calidad'],codeReviewer:['Code reviewer','Revisor de código'],
  productManager:['Product manager','Responsable de producto'],helper:['Helper','Ayudante'],customRole:['Custom','Personalizado'],
  
  
  
  
  
  
  
  
  
  
  
  
  roleName:['Role name','Nombre del rol'],roleDescription:['Description','Descripción'],
  roleDescriptionHint:['It becomes the agent’s context.','Se convierte en el contexto del agente.'],roleCount:['{count} of {max}','{count} de {max}'],
  roleNameRequired:['Enter a role name.','Se debe ingresar un nombre para el rol.'],roleNameLong:['The name can have up to {max} characters.','El nombre admite hasta {max} caracteres.'],
  roleNameLine:['The name must be a single line of plain text.','El nombre debe ser una sola línea de texto simple.'],
  roleDescriptionRequired:['Enter a description.','Se debe ingresar una descripción.'],roleDescriptionLong:['The description can have up to {max} characters.','La descripción admite hasta {max} caracteres.'],
  overseer:['Overseer','Overseer'],adjutant:['Adjutant','Adjutant'],executive:['Executive','Executive'],incubator:['Incubator','Incubator'],genesis:['Genesis','Genesis'],master:['You','Persona'],
  worksInNone:['None','Ninguno'],worksInNoneHint:['Not tied to a repository.','Sin vínculo con un repositorio.'],
  noRepositoryHint:['No repository has been added yet, so the conversation is not tied to one.','Todavía no se agregó ningún repositorio, por eso la conversación no queda vinculada a ninguno.'],
  noAgentValue:['No connected agent','Ningún agente conectado'],
  
  rolesReading:['Reading the roles.','Leyendo los roles.'],rolesFailed:['The roles could not be read.','No se pudieron leer los roles.'],
  conversationFailed:['The conversation was not created.','No se creó la conversación.'],
  conversationStale:['The roles or repositories changed. The choices were refreshed; check them and create again.','Los roles o repositorios cambiaron. Se actualizaron las opciones; se deben revisar y volver a crear.'],
  conversationAgent:['Choose an agent that is available on this device.','Se debe elegir un agente disponible en este dispositivo.'],
  conversationUnreachable:['The service did not answer. Retry sends the same request, so nothing is created twice.','El servicio no respondió. Reintentar envía la misma solicitud, por lo que nada se crea dos veces.'],
  coordinator:['Coordinator','Coordinador'],planner:['Planner','Planificador'],builder:['Builder','Implementador'],reviewer:['Reviewer','Revisor'],
  // Repositories found (board 3-2a to 3-2e): the offer is a title and a purpose; Choose opens a list of the folders, each with its repositories.
  repositoriesPurpose:['Agents can work in any repository that is added.','Los agentes pueden trabajar en cualquier repositorio que se agregue.'],
  chooserTitle:['Choose repositories','Elegir repositorios'],chooserSearch:['Search','Buscar'],chooserCancel:['Cancel','Cancelar'],
  chooserAdd:['Add {count}','Agregar {count}'],chooserAddNone:['Add','Agregar'],chooserOf:['{on} of {total}','{on} de {total}'],
  chooserHint:['A folder with many repositories becomes an environment, and each repository a project. Worktrees show inside their repository.','Una carpeta con muchos repositorios se vuelve un entorno y cada repositorio, un proyecto. Los worktrees aparecen dentro de su repositorio.'],
  chooserNone:['No repository matches.','Ningún repositorio coincide.'],chooserFolder:['{name}, {count} repositories','{name}, {count} repositorios'],
  repositoriesAddedIn:['{count} repositories added in {folders}.','{count} repositorios agregados en {folders}.'],
  // The project panel (board 6-08, 6-11): its folder, then its agents and its resources.
  projectAgents:['Agents','Agentes'],projectResources:['Resources','Recursos'],projectFolder:['Folder','Carpeta'],projectChange:['Change','Cambiar'],
  projectLead:['Lead','Líder'],projectOpen:['Open','Abrir'],projectNoResources:['No boards or texts yet.','Todavía no hay tableros ni textos.'],
  projectNoAgents:['No agents yet.','Todavía no hay agentes.'],projectAgentOne:['1 agent','1 agente'],projectAgentMany:['{count} agents','{count} agentes'],
  projectNoFolder:['No folder','Sin carpeta'],projectLinkFolder:['Folder','Carpeta'],projectUnlink:['Remove folder','Quitar carpeta'],
  resourceBoard:['Blueprint','Blueprint'],resourceText:['Void','Void'],projectPanelTabs:['Project','Proyecto'],
  // Details of an agent (board 5-3 to 5-5) and the pending cards (5-2).
  detailsFolders:['Folders','Carpetas'],detailsAdd:['Add','Agregar'],detailsRemove:['Remove','Quitar'],detailsMain:['Main','Principal'],detailsChanges:['Changes','Cambios'],
  detailsEditor:['Editor','Editor'],detailsNoFolder:['No folder','Sin carpeta'],detailsAskFirst:['Ask first','Preguntar antes'],detailsPlace:['Place in the M1ND','Lugar en la M1ND'],
  detailsRole:['Role','Rol'],detailsProvider:['Provider','Proveedor'],detailsProject:['Project','Proyecto'],detailsNoProject:['No project','Sin proyecto'],
  detailsFolderLater:['{path} counts from the next message.','{path} cuenta desde el próximo mensaje.'],
  pendingTitle:['Pending','Pendientes'],pendingOne:['1 card','1 tarjeta'],pendingMany:['{count} cards','{count} tarjetas'],pendingClose:['Close','Cerrar'],
  permissionPurposeCommit:['In {repository}','En {repository}'],permissionPurposePush:['To {remote}','A {remote}'],
});
// Lyra answers its grant's state; while it is pending or revoked that word stands wherever Lyra is listed.
export function lyraGrant(language, item) {
  const key = { lyra_pending: 'lyraPending', lyra_revoked: 'lyraRevoked' }[item?.availability];
  return key ? startText(language, key) : '';
}

export function startText(language,key,values={}){
  const pair=START_COPY[key];if(!pair)throw new Error('Unknown start copy key: '+key);
  return pair[language==='es'?1:0].replace(/\{([a-zA-Z]+)\}/g,(_match,name)=>String(values[name]??'{'+name+'}'));
}
// The roles a person can give a new agent, in the order the picker lists them. The service takes the same ids.
export const AGENT_ROLES=Object.freeze(['executor','overlord','ux-designer','ui-designer','writer','game-designer','security-consultant','qa','code-reviewer','product-manager','helper','custom']);
export const ROLE_NAME_MAX=60,ROLE_DESCRIPTION_MAX=4000;
const ROLE_KEYS=Object.freeze({executor:'executor',overlord:'overlord','ux-designer':'uxDesigner','ui-designer':'uiDesigner',writer:'writer','game-designer':'gameDesigner',
  'security-consultant':'securityConsultant',qa:'qa','code-reviewer':'codeReviewer','product-manager':'productManager',helper:'helper',custom:'customRole',
  overseer:'overseer',adjutant:'adjutant',executive:'executive',incubator:'incubator',genesis:'genesis',master:'master',agent:'agent',
  coordinator:'coordinator',planner:'planner',builder:'builder',reviewer:'reviewer'});
// A role id the app does not know reads as a plain agent, never as the id. A custom role reads as the name its person gave it.
export function roleLabel(language,role,roleName=null){
  const name=role==='custom'&&typeof roleName==='string'?roleName.trim():'';
  if(name)return name;
  return startText(language,typeof role==='string'&&Object.hasOwn(ROLE_KEYS,role)?ROLE_KEYS[role]:'agent');
}

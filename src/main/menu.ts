import { Menu, type MenuItemConstructorOptions } from 'electron'

/** The macOS menu bar; every item is handed to the renderer, which runs it. */
export function buildMenu(dispatch: (action: string) => void, extra: MenuItemConstructorOptions[] = []): void {
  const menu = (channel: string) => () => dispatch(channel)
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'SlashCode',
        submenu: [
          { role: 'about', label: 'À propos de SlashCode' },
          { type: 'separator' },
          { label: 'Paramètres…', accelerator: 'Cmd+,', click: menu('settings') },
          ...(extra.length ? [{ type: 'separator' } as MenuItemConstructorOptions, ...extra] : []),
          { type: 'separator' },
          { role: 'hide', label: 'Masquer SlashCode' },
          { role: 'hideOthers', label: 'Masquer les autres' },
          { type: 'separator' },
          { role: 'quit', label: 'Quitter SlashCode' }
        ]
      },
      {
        label: 'Fichier',
        submenu: [
          { label: 'Nouvelle session', accelerator: 'Cmd+T', click: menu('new-session') },
          { label: 'Nouveau projet…', accelerator: 'Cmd+Shift+N', click: menu('new-project') },
          { label: 'Importer depuis Claude…', accelerator: 'Cmd+I', click: menu('import') },
          { type: 'separator' },
          { label: 'Fermer la session', accelerator: 'Cmd+W', click: menu('close-session') },
          { type: 'separator' },
          { label: 'Dicter un prompt', accelerator: 'Cmd+D', click: menu('dictate') }
        ]
      },
      {
        label: 'Édition',
        submenu: [
          { role: 'undo', label: 'Annuler' },
          { role: 'redo', label: 'Rétablir' },
          { type: 'separator' },
          { role: 'cut', label: 'Couper' },
          { role: 'copy', label: 'Copier' },
          { role: 'paste', label: 'Coller' },
          { role: 'selectAll', label: 'Tout sélectionner' }
        ]
      },
      {
        label: 'Affichage',
        submenu: [
          { label: 'Exécuter… (aller à)', accelerator: 'Cmd+K', click: menu('palette') },
          { label: 'Poste de travail', accelerator: 'Cmd+Shift+H', click: menu('home') },
          { label: 'Afficher/masquer le volet Notes', accelerator: 'Cmd+J', click: menu('toggle-side') },
          { type: 'separator' },
          { label: 'Session précédente', accelerator: 'Cmd+Shift+[', click: menu('prev-session') },
          { label: 'Session suivante', accelerator: 'Cmd+Shift+]', click: menu('next-session') },
          { label: 'Prochaine session en attente', accelerator: 'Cmd+Shift+A', click: menu('next-attention') },
          { type: 'separator' },
          { label: 'Une session', accelerator: 'Alt+Cmd+1', click: menu('split-1') },
          { label: 'Deux sessions côte à côte', accelerator: 'Alt+Cmd+2', click: menu('split-2') },
          { label: 'Trois sessions', accelerator: 'Alt+Cmd+3', click: menu('split-3') },
          { label: 'Quatre sessions', accelerator: 'Alt+Cmd+4', click: menu('split-4') },
          { type: 'separator' },
          { role: 'zoomIn', label: 'Agrandir' },
          { role: 'zoomOut', label: 'Réduire' },
          { role: 'resetZoom', label: 'Taille réelle' },
          { role: 'togglefullscreen', label: 'Plein écran' },
          { role: 'toggleDevTools', label: 'Outils de développement' }
        ]
      },
      { role: 'windowMenu', label: 'Fenêtre' }
    ])
  )
}

import * as vscode from 'vscode';
import { TensorProvider } from './tensorProvider';
import { PreviewKeysProvider } from './previewKeysProvider';

export function activate(context: vscode.ExtensionContext) {
	console.log('Congratulations, your extension "visible-shape" is now active!');

	const tensorProvider = new TensorProvider(context);
	vscode.window.registerTreeDataProvider('visibleShapeView', tensorProvider);

    const keysProvider = new PreviewKeysProvider(context);
    vscode.window.registerTreeDataProvider('visibleShapeKeysView', keysProvider);

	context.subscriptions.push(
		vscode.commands.registerCommand('visible-shape.addVar', async (arg?: any) => {
            let variableName: string | undefined = undefined;
            
            // Check if invoked from Debug Variables context menu or similar
            if (arg && (arg.variable || arg.expression)) {
                // Debug adapter protocol variable structure or generic item
                variableName = arg.variable ? arg.variable.name : arg.expression;
            }

            // If not found yet, check editor selection
            if (!variableName) {
                const editor = vscode.window.activeTextEditor;
                if (editor) {
                    const selection = editor.selection;
                    if (!selection.isEmpty) {
                        variableName = editor.document.getText(selection).trim();
                    }
                }
            }

            // If still nothing, ask user
            if (!variableName) {
                variableName = await vscode.window.showInputBox({
                    placeHolder: 'Enter variable name (e.g. my_tensor)',
                    prompt: 'Add a variable to watch'
                });
            }

			if (variableName) {
				tensorProvider.addVariable(variableName);
			}
		}),
        vscode.commands.registerCommand('visible-shape.editVar', async (item: any) => {
            // item is the TensorItem
            if (item && item.variableName) {
                const newName = await vscode.window.showInputBox({
                    placeHolder: 'Edit variable name',
                    value: item.variableName
                });
                if (newName && newName !== item.variableName) {
                    tensorProvider.editVariable(item, newName);
                }
            }
        }),
		vscode.commands.registerCommand('visible-shape.removeVar', (item: any) => {
			tensorProvider.removeVariable(item);
		}),
		vscode.commands.registerCommand('visible-shape.refresh', () => {
			tensorProvider.refresh();
		}),
        // Key management commands
        vscode.commands.registerCommand('visible-shape.addKey', () => {
            keysProvider.addKey();
        }),
        vscode.commands.registerCommand('visible-shape.editKey', (item: any) => {
            keysProvider.editKey(item);
        }),
        vscode.commands.registerCommand('visible-shape.removeKey', (item: any) => {
            keysProvider.removeKey(item);
        }),
        // Refresh when debug session changes or steps
        vscode.debug.onDidChangeActiveDebugSession(() => tensorProvider.refresh()),
        vscode.debug.onDidReceiveDebugSessionCustomEvent(() => tensorProvider.refresh()) // might need specific filtering
	);

    // Hook into debug steps to auto-refresh
    vscode.debug.registerDebugAdapterTrackerFactory('*', {
        createDebugAdapterTracker(session: vscode.DebugSession) {
            return {
                onDidSendMessage: (message) => {
                    if (message.type === 'event' && (message.event === 'stopped' || message.event === 'continued')) {
                        tensorProvider.refresh();
                    }
                }
            };
        }
    });
}

export function deactivate() {}

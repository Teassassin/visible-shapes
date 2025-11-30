import * as vscode from 'vscode';

export class PreviewKeysProvider implements vscode.TreeDataProvider<KeyItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<KeyItem | undefined | null | void> = new vscode.EventEmitter<KeyItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<KeyItem | undefined | null | void> = this._onDidChangeTreeData.event;

    constructor(private context: vscode.ExtensionContext) {
        // Listen for configuration changes to auto-refresh
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('visible-shape.previewKeys')) {
                this.refresh();
            }
        });
    }

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: KeyItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: KeyItem): KeyItem[] {
        if (element) {
            return []; // No nesting
        }

        const config = vscode.workspace.getConfiguration('visible-shape');
        const keys = config.get<string[]>('previewKeys', []);

        return keys.map(k => new KeyItem(k));
    }

    async addKey(): Promise<void> {
        const newKey = await vscode.window.showInputBox({ prompt: "Enter new preview key" });
        if (newKey) {
            const config = vscode.workspace.getConfiguration('visible-shape');
            const keys = config.get<string[]>('previewKeys', []);
            if (!keys.includes(newKey)) {
                keys.push(newKey);
                await config.update('previewKeys', keys, vscode.ConfigurationTarget.Global);
            }
        }
    }

    async editKey(item: KeyItem): Promise<void> {
        const newKey = await vscode.window.showInputBox({ prompt: "Edit preview key", value: item.label });
        if (newKey && newKey !== item.label) {
            const config = vscode.workspace.getConfiguration('visible-shape');
            const keys = config.get<string[]>('previewKeys', []);
            const idx = keys.indexOf(item.label);
            if (idx > -1) {
                keys[idx] = newKey;
                await config.update('previewKeys', keys, vscode.ConfigurationTarget.Global);
            }
        }
    }

    async removeKey(item: KeyItem): Promise<void> {
        const config = vscode.workspace.getConfiguration('visible-shape');
        const keys = config.get<string[]>('previewKeys', []);
        const idx = keys.indexOf(item.label);
        if (idx > -1) {
            keys.splice(idx, 1);
            await config.update('previewKeys', keys, vscode.ConfigurationTarget.Global);
        }
    }
}

class KeyItem extends vscode.TreeItem {
    constructor(public readonly label: string) {
        super(label, vscode.TreeItemCollapsibleState.None);
        this.contextValue = 'previewKey';
        this.iconPath = new vscode.ThemeIcon('key');
    }
}

import * as vscode from 'vscode';

interface WatchedVar {
    name: string;
    accessor?: string; // e.g. "[0]" or "['key']"
}

// Helper to strip quotes
function stripQuotes(s: string): string {
    if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
        return s.substring(1, s.length - 1);
    }
    return s;
}

export class TensorProvider implements vscode.TreeDataProvider<TensorItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<TensorItem | undefined | null | void> = new vscode.EventEmitter<TensorItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<TensorItem | undefined | null | void> = this._onDidChangeTreeData.event;

    private watchedVariables: WatchedVar[] = [];
    private storageKey = 'visible-shape.watchedVariables';

    constructor(private context: vscode.ExtensionContext) {
        const stored = context.workspaceState.get<any[]>(this.storageKey, []);
        // Migrate old string[] to WatchedVar[]
        if (stored.length > 0 && typeof stored[0] === 'string') {
            this.watchedVariables = stored.map(s => ({ name: s }));
        } else {
            this.watchedVariables = stored;
        }
    }

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    addVariable(name: string): void {
        if (!this.watchedVariables.find(v => v.name === name)) {
            this.watchedVariables.push({ name });
            this.context.workspaceState.update(this.storageKey, this.watchedVariables);
            this.refresh();
        }
    }

    editVariable(item: TensorItem, newName: string): void {
        if (item.contextValue === 'variable' && item.variableName) {
            const index = this.watchedVariables.findIndex(v => v.name === item.variableName);
            if (index !== -1) {
                this.watchedVariables[index] = { name: newName, accessor: this.watchedVariables[index].accessor };
                this.context.workspaceState.update(this.storageKey, this.watchedVariables);
                this.refresh();
            }
        }
    }

    removeVariable(item: TensorItem): void {
        if (item.contextValue === 'variable' && item.variableName) {
            this.watchedVariables = this.watchedVariables.filter(v => v.name !== item.variableName);
            this.context.workspaceState.update(this.storageKey, this.watchedVariables);
            this.refresh();
        }
    }

    getTreeItem(element: TensorItem): vscode.TreeItem {
        return element;
    }

    async getChildren(element?: TensorItem): Promise<TensorItem[]> {
        if (!vscode.debug.activeDebugSession) {
            if (!element) {
                return [new TensorItem('No active debug session', vscode.TreeItemCollapsibleState.None)];
            }
            return [];
        }

        if (!element) {
            // Root: list variables
            return this.watchedVariables.map(v => {
                const label = v.name + (v.accessor ? ` ${v.accessor}` : '');
                const item = new TensorItem(label, vscode.TreeItemCollapsibleState.Collapsed, 'variable');
                item.variableName = v.name;
                return item;
            });
        } else if (element.contextValue === 'variable' && element.variableName) {
            // Children of a variable: fetch attributes
            const v = this.watchedVariables.find(x => x.name === element.variableName);
            return this.fetchTensorAttributes(v || { name: element.variableName });
        }

        return [];
    }

    private async fetchTensorAttributes(watched: WatchedVar): Promise<TensorItem[]> {
        const session = vscode.debug.activeDebugSession;
        if (!session) { return []; }

        const getTopFrameId = async (): Promise<number | undefined> => {
            try {
                const threadsResp = await session.customRequest('threads', {});
                if (!threadsResp.threads || threadsResp.threads.length === 0) return undefined;
                const threadId = threadsResp.threads[0].id;
                const stackResp = await session.customRequest('stackTrace', { threadId, startFrame: 0, levels: 1 });
                if (!stackResp.stackFrames || stackResp.stackFrames.length === 0) return undefined;
                return stackResp.stackFrames[0].id;
            } catch (e) {
                return undefined;
            }
        };

        const evalCode = async (expr: string) => {
            try {
                const frameId = await getTopFrameId();
                const args: any = { expression: expr, context: 'repl' };
                if (frameId !== undefined) args.frameId = frameId;
                const reply = await session.customRequest('evaluate', args);
                return reply.result;
            } catch (e: any) {
                return `Error: ${e.message || e}`;
            }
        };

        // Get prioritized keys from configuration
        const config = vscode.workspace.getConfiguration('visible-shape');
        const previewKeys = config.get<string[]>('previewKeys', []);
        // Hack: Convert JSON ["a", "b"] to Python list literal ['a', 'b'] to avoid quote escaping hell in exec string
        const previewKeysPython = "[" + previewKeys.map(k => `'${k}'`).join(", ") + "]";

        // Python script to inspect the variable
        // We use a multi-line script with 'exec' for better readability and stability.
        const accessor = watched.accessor || ""; 
        
        // We use a unique function name to avoid collisions, though local scope helps.
        const pythonScript = `
exec("""
import json
import base64
try:
    import torch
except ImportError:
    torch = None

try:
    import numpy as np
except ImportError:
    np = None

def _vs_inspect(target, keys):
    def is_tensor(obj):
        return torch is not None and torch.is_tensor(obj)

    def is_numpy(obj):
        return np is not None and isinstance(obj, np.ndarray)

    def get_shape(obj):
        if is_tensor(obj): return str(obj.shape)
        if is_numpy(obj): return str(obj.shape)
        return None

    def get_dtype(obj):
        if is_tensor(obj): return str(obj.dtype)
        if is_numpy(obj): return str(obj.dtype)
        return None

    def get_deep_tensor(obj, depth=0, limit=4):
        if depth > limit: return None
        
        if is_tensor(obj):
            return {"path": "", "shape": str(obj.shape), "dtype": str(obj.dtype), "kind": "Tensor"}
        if is_numpy(obj):
            return {"path": "", "shape": str(obj.shape), "dtype": str(obj.dtype), "kind": "ndarray"}
        
        if isinstance(obj, dict):
            # Sort keys: prioritized keys first, then others
            obj_keys = list(obj.keys())
            p_keys = [k for k in keys if k in obj]
            other_keys = [k for k in obj_keys if k not in p_keys]
            
            for k in p_keys + other_keys:
                v = obj[k]
                res = get_deep_tensor(v, depth + 1, limit)
                if res:
                    return {"path": f"['{k}']" + res["path"], "shape": res["shape"], "dtype": res["dtype"], "kind": res["kind"]}
        elif isinstance(obj, (list, tuple)):
            for i, x in enumerate(obj):
                res = get_deep_tensor(x, depth + 1, limit)
                if res:
                    return {"path": f"[{i}]" + res["path"], "shape": res["shape"], "dtype": res["dtype"], "kind": res["kind"]}
        elif hasattr(obj, '__dict__'):
            for k, v in vars(obj).items():
                res = get_deep_tensor(v, depth + 1, limit)
                if res:
                    return {"path": f".{k}" + res["path"], "shape": res["shape"], "dtype": res["dtype"], "kind": res["kind"]}
        return None

    preview_key = None
    preview_summary = None
    
    if isinstance(target, dict):
        preview_key = next((k for k in keys if k in target), next(iter(target), None))
        if preview_key is not None:
             val = target[preview_key]
             if is_tensor(val):
                 preview_summary = f"Tensor({val.shape}, {val.dtype})"
             elif is_numpy(val):
                 preview_summary = f"ndarray({val.shape}, {val.dtype})"
             else:
                 preview_summary = str(val)
    elif isinstance(target, (list, tuple)) and len(target) > 0:
        preview_key = 0
        val = target[0]
        if is_tensor(val):
             preview_summary = f"Tensor({val.shape}, {val.dtype})"
        elif is_numpy(val):
             preview_summary = f"ndarray({val.shape}, {val.dtype})"
        else:
             preview_summary = str(val)

    # Truncate long summary
    if preview_summary and len(preview_summary) > 50:
        preview_summary = preview_summary[:47] + "..."

    res = {
        "type": type(target).__name__,
        "is_tensor": is_tensor(target),
        "is_numpy": is_numpy(target),
        "shape": get_shape(target),
        "dtype": get_dtype(target),
        "device": str(target.device) if is_tensor(target) else None,
        "requires_grad": str(target.requires_grad) if is_tensor(target) else None,
        "len": len(target) if hasattr(target, "__len__") and not is_tensor(target) and not is_numpy(target) else None,
        "preview_key": preview_key,
        "preview_summary": preview_summary,
        "deep_tensor": get_deep_tensor(target)
    }
    return base64.b64encode(json.dumps(res).encode('utf-8')).decode('utf-8')

_vs_result = _vs_inspect(${watched.name}${accessor}, ${previewKeysPython})
""") or _vs_result
`;

        // Note: We do NOT use .replace(/\n/g, " ") here. We rely on the debugger handling multi-line exec strings.
        
        const result = await evalCode(pythonScript);

        if (result.startsWith('Error') || result.startsWith("'Error")) {
             return [new TensorItem(`Status: ${result}`, vscode.TreeItemCollapsibleState.None)];
        }

        try {
            // The result from debugger might be quoted, e.g., "'eyJ...'"
            let b64Str = result;
            if ((b64Str.startsWith("'") && b64Str.endsWith("'")) || (b64Str.startsWith('"') && b64Str.endsWith('"'))) {
                b64Str = stripQuotes(b64Str);
            }
            
            // Decode Base64
            const jsonStr = Buffer.from(b64Str, 'base64').toString('utf-8');

            const data = JSON.parse(jsonStr);
            const items: TensorItem[] = [];

            if (data.is_tensor) {
                items.push(new TensorItem(`shape: ${data.shape}`, vscode.TreeItemCollapsibleState.None));
                items.push(new TensorItem(`dtype: ${data.dtype}`, vscode.TreeItemCollapsibleState.None));
                items.push(new TensorItem(`device: ${data.device}`, vscode.TreeItemCollapsibleState.None));
                items.push(new TensorItem(`requires_grad: ${data.requires_grad}`, vscode.TreeItemCollapsibleState.None));
            } else if (data.is_numpy) {
                items.push(new TensorItem(`shape: ${data.shape}`, vscode.TreeItemCollapsibleState.None));
                items.push(new TensorItem(`dtype: ${data.dtype}`, vscode.TreeItemCollapsibleState.None));
                items.push(new TensorItem(`(NumPy Array)`, vscode.TreeItemCollapsibleState.None));
            } else {
                // Container or other object
                items.push(new TensorItem(`Type: ${data.type} ${data.len !== null ? `(len=${data.len})` : ''}`, vscode.TreeItemCollapsibleState.None));
                
                // Show deep tensor if found
                if (data.deep_tensor) {
                    const kind = data.deep_tensor.kind || "Tensor";
                    items.push(new TensorItem(`Found ${kind} at: ${data.deep_tensor.path}`, vscode.TreeItemCollapsibleState.None));
                    items.push(new TensorItem(`  shape: ${data.deep_tensor.shape}`, vscode.TreeItemCollapsibleState.None));
                    items.push(new TensorItem(`  dtype: ${data.deep_tensor.dtype}`, vscode.TreeItemCollapsibleState.None));
                }

                // Show preview key hint if available
                if (data.preview_key !== null) {
                    let keyDisplay = typeof data.preview_key === 'string' ? `'${data.preview_key}'` : `${data.preview_key}`;
                    let summary = data.preview_summary ? `: ${data.preview_summary}` : '';
                     items.push(new TensorItem(`Preview [${keyDisplay}]${summary}`, vscode.TreeItemCollapsibleState.None));
                } else if (data.len === 0) {
                    items.push(new TensorItem(`(Empty)`, vscode.TreeItemCollapsibleState.None));
                }
            }

            return items;

        } catch (e) {
            return [new TensorItem(`Parse Error: ${e}`, vscode.TreeItemCollapsibleState.None), new TensorItem(`Raw: ${result}`, vscode.TreeItemCollapsibleState.None)];
        }
    }
}

class TensorItem extends vscode.TreeItem {
    public variableName?: string;

    constructor(
        public readonly label: string,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly contextValue: string = 'attribute'
    ) {
        super(label, collapsibleState);
        this.tooltip = this.label;
        if (contextValue === 'variable') {
            this.iconPath = new vscode.ThemeIcon('symbol-variable');
        } else {
            this.iconPath = new vscode.ThemeIcon('symbol-field');
        }
    }
}

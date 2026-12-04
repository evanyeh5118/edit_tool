# **Modular Academic Writing — Core Design Specification**

The application is a **LaTeX-native, graph-based writing environment with module-level AI assistance**. Instead of treating a manuscript as a continuous text document, it represents writing as a network of independently editable, versioned and composable modules.

## **1. Writing module**

A module represents a self-contained writing unit, which can be a section, subsection, paragraph or smaller text fragment.

Each module contains:

- **Content:** Native LaTeX source.
- **Versions:** Multiple alternative implementations of the same writing unit.
- **Active version:** Exactly one version selected for manuscript composition.
- **Chat space:** An independent AI conversation dedicated to the module.
- **Subgraph (optional):** A nested graph representing its internal decomposition.

Module design: alternative versions are represented as tabs within the same graph node, rather than separate nodes.

## **2. Operator I — Decomposition**

**Objective:** Automatically transform a long text into a structured graph of smaller writing modules.

The AI agent analyzes the semantic and argumentative structure of the original text, identifies meaningful boundaries, and constructs corresponding modules and their relationships.

The decomposition operator should support:

- Automatic semantic segmentation.
- Automatic module naming.
- Identification of logical and sequential relationships.
- Recursive decomposition of individual modules.
- Preservation of the original text and LaTeX syntax.

Decomposition should initially be non-destructive: the original content remains available, and assembling the extracted modules should reproduce it.

## **3. Operator II — Modification**

**Objective:** Generate alternative versions of an existing module through manual editing or AI-assisted rewriting.

Unlike the previous evolution graph design, alternative versions do **not** create additional graph nodes. Instead, they are stored as tabs within the same module.

### **Research gap**

Module B

V1V2 ✓V3

**Theory-driven**

Active version

Existing approaches lack rigorous theoretical guarantees under heterogeneous operating conditions.

Currently active

Current manuscript output — V2

Existing approaches lack rigorous theoretical guarantees under heterogeneous operating conditions.

Interactive demonstration of version inspection and activation.

The modification workflow is:

1. Select a module.
2. Edit its content manually or provide an AI instruction.
3. Save the resulting content as a new version.
4. Compare alternative versions.
5. Activate the preferred version.

**The graph topology remains unchanged when a module is modified.** Only its internal version collection changes.

This separates two fundamentally different concepts:

| Graph-level changes           | Module-level changes          |
| ----------------------------- | ----------------------------- |
| Creating modules              | Rewriting content             |
| Decomposing modules           | Alternative formulations      |
| Connecting modules            | Prompt-based modifications    |
| Changing manuscript structure | Selecting a preferred version |

## **4. Independent AI chat space**

Each module owns a persistent, independent AI conversation.

**Research gap — AI workspace**

Module B · 3 versions

Rewrite this paragraph to emphasize the lack of theoretical guarantees rather than practical limitations.

The revised paragraph emphasizes the theoretical research gap while preserving the original research objective.

Generated version V2

Existing approaches lack rigorous theoretical guarantees under heterogeneous operating conditions.

Now generate another version emphasizing practical deployment.

Generated version V3

Practical deployment remains constrained by the limited robustness of existing approaches.

Illustrative module-specific conversation.

The chat space maintains its own conversation history, modification instructions, generated versions and selected contextual information.

This provides **conversation-level modularity**, in addition to content-level modularity.

The conversation belongs to the module, not to an individual version. However, each generation operation should record which version was used as its input.

An independent chat does not necessarily mean isolated context. The agent can still access relevant parent modules, neighboring modules and global manuscript information when necessary.

## **5. Updated application architecture**

\#chatgpt-mermaid-\_r_32b\_{font-family:-apple-system-body,ui-sans-serif,-apple-system,system-ui,"Segoe UI",Helvetica,"Apple Color Emoji",Arial,sans-serif,"Segoe UI Emoji","Segoe UI Symbol";font-size:16px;fill:rgb(237, 237, 237);}@keyframes edge-animation-frame{from{stroke-dashoffset:0;}}@keyframes dash{to{stroke-dashoffset:0;}}#chatgpt-mermaid-\_r_32b\_ .edge-animation-slow{stroke-dasharray:9,5!important;stroke-dashoffset:900;animation:dash 50s linear infinite;stroke-linecap:round;}#chatgpt-mermaid-\_r_32b\_ .edge-animation-fast{stroke-dasharray:9,5!important;stroke-dashoffset:900;animation:dash 20s linear infinite;stroke-linecap:round;}#chatgpt-mermaid-\_r_32b\_ .error-icon{fill:rgb(48, 48, 48);}#chatgpt-mermaid-\_r_32b\_ .error-text{fill:rgb(237, 237, 237);stroke:rgb(237, 237, 237);}#chatgpt-mermaid-\_r_32b\_ .edge-thickness-normal{stroke-width:1px;}#chatgpt-mermaid-\_r_32b\_ .edge-thickness-thick{stroke-width:3.5px;}#chatgpt-mermaid-\_r_32b\_ .edge-pattern-solid{stroke-dasharray:0;}#chatgpt-mermaid-\_r_32b\_ .edge-thickness-invisible{stroke-width:0;fill:none;}#chatgpt-mermaid-\_r_32b\_ .edge-pattern-dashed{stroke-dasharray:3;}#chatgpt-mermaid-\_r_32b\_ .edge-pattern-dotted{stroke-dasharray:2;}#chatgpt-mermaid-\_r_32b\_ .marker{fill:rgb(175, 175, 175);stroke:rgb(175, 175, 175);}#chatgpt-mermaid-\_r_32b\_ .marker.cross{stroke:rgb(175, 175, 175);}#chatgpt-mermaid-\_r_32b\_ svg{font-family:-apple-system-body,ui-sans-serif,-apple-system,system-ui,"Segoe UI",Helvetica,"Apple Color Emoji",Arial,sans-serif,"Segoe UI Emoji","Segoe UI Symbol";font-size:16px;}#chatgpt-mermaid-\_r_32b\_ p{margin:0;}#chatgpt-mermaid-\_r_32b\_ .label{font-family:-apple-system-body,ui-sans-serif,-apple-system,system-ui,"Segoe UI",Helvetica,"Apple Color Emoji",Arial,sans-serif,"Segoe UI Emoji","Segoe UI Symbol";color:rgb(237, 237, 237);}#chatgpt-mermaid-\_r_32b\_ .cluster-label text{fill:rgb(237, 237, 237);}#chatgpt-mermaid-\_r_32b\_ .cluster-label span{color:rgb(237, 237, 237);}#chatgpt-mermaid-\_r_32b\_ .cluster-label span p{background-color:transparent;}#chatgpt-mermaid-\_r_32b\_ .label text,#chatgpt-mermaid-\_r_32b\_ span{fill:rgb(237, 237, 237);color:rgb(237, 237, 237);}#chatgpt-mermaid-\_r_32b\_ .node rect,#chatgpt-mermaid-\_r_32b\_ .node circle,#chatgpt-mermaid-\_r_32b\_ .node ellipse,#chatgpt-mermaid-\_r_32b\_ .node polygon,#chatgpt-mermaid-\_r_32b\_ .node path{fill:rgb(19, 33, 54);stroke:rgb(31, 78, 148);stroke-width:1px;}#chatgpt-mermaid-\_r_32b\_ .rough-node .label text,#chatgpt-mermaid-\_r_32b\_ .node .label text,#chatgpt-mermaid-\_r_32b\_ .image-shape .label,#chatgpt-mermaid-\_r_32b\_ .icon-shape .label{text-anchor:middle;}#chatgpt-mermaid-\_r_32b\_ .node .katex path{fill:#000;stroke:#000;stroke-width:1px;}#chatgpt-mermaid-\_r_32b\_ .rough-node .label,#chatgpt-mermaid-\_r_32b\_ .node .label,#chatgpt-mermaid-\_r_32b\_ .image-shape .label,#chatgpt-mermaid-\_r_32b\_ .icon-shape .label{text-align:center;}#chatgpt-mermaid-\_r_32b\_ .node.clickable{cursor:pointer;}#chatgpt-mermaid-\_r_32b\_ .root .anchor path{fill:rgb(175, 175, 175)!important;stroke-width:0;stroke:rgb(175, 175, 175);}#chatgpt-mermaid-\_r_32b\_ .arrowheadPath{fill:rgb(175, 175, 175);}#chatgpt-mermaid-\_r_32b\_ .edgePath .path{stroke:rgb(175, 175, 175);stroke-width:1px;}#chatgpt-mermaid-\_r_32b\_ .flowchart-link{stroke:rgb(175, 175, 175);fill:none;}#chatgpt-mermaid-\_r_32b\_ .edgeLabel{background-color:rgb(14, 14, 14);text-align:center;}#chatgpt-mermaid-\_r_32b\_ .edgeLabel p{background-color:rgb(14, 14, 14);}#chatgpt-mermaid-\_r_32b\_ .edgeLabel rect{opacity:0.5;background-color:rgb(14, 14, 14);fill:rgb(14, 14, 14);}#chatgpt-mermaid-\_r_32b\_ .labelBkg{background-color:rgba(14, 14, 14, 0.5);}#chatgpt-mermaid-\_r_32b\_ .cluster rect{fill:rgb(48, 48, 48);stroke:rgba(255, 255, 255, 0.15);stroke-width:1px;}#chatgpt-mermaid-\_r_32b\_ .cluster text{fill:rgb(237, 237, 237);}#chatgpt-mermaid-\_r_32b\_ .cluster span{color:rgb(237, 237, 237);}#chatgpt-mermaid-\_r_32b\_ div.mermaidTooltip{position:absolute;text-align:center;max-width:200px;padding:2px;font-family:-apple-system-body,ui-sans-serif,-apple-system,system-ui,"Segoe UI",Helvetica,"Apple Color Emoji",Arial,sans-serif,"Segoe UI Emoji","Segoe UI Symbol";font-size:12px;background:rgb(48, 48, 48);border:1px solid rgba(255, 255, 255, 0.15);border-radius:2px;pointer-events:none;z-index:100;}#chatgpt-mermaid-\_r_32b\_ .flowchartTitleText{text-anchor:middle;font-size:18px;fill:rgb(237, 237, 237);}#chatgpt-mermaid-\_r_32b\_ rect.text{fill:none;stroke-width:0;}#chatgpt-mermaid-\_r_32b\_ .icon-shape,#chatgpt-mermaid-\_r_32b\_ .image-shape{background-color:rgb(14, 14, 14);text-align:center;}#chatgpt-mermaid-\_r_32b\_ .icon-shape p,#chatgpt-mermaid-\_r_32b\_ .image-shape p{background-color:rgb(14, 14, 14);padding:2px;}#chatgpt-mermaid-\_r_32b\_ .icon-shape .label rect,#chatgpt-mermaid-\_r_32b\_ .image-shape .label rect{opacity:0.5;background-color:rgb(14, 14, 14);fill:rgb(14, 14, 14);}#chatgpt-mermaid-\_r_32b\_ .label-icon{display:inline-block;height:1em;overflow:visible;vertical-align:-0.125em;}#chatgpt-mermaid-\_r_32b\_ .node .label-icon path{fill:currentColor;stroke:revert;stroke-width:revert;}#chatgpt-mermaid-\_r_32b\_ .node .neo-node{stroke:rgb(31, 78, 148);}#chatgpt-mermaid-\_r_32b\_ [data-look="neo"].node rect,#chatgpt-mermaid-\_r_32b\_ [data-look="neo"].cluster rect,#chatgpt-mermaid-\_r_32b\_ [data-look="neo"].node polygon{stroke:url(#chatgpt-mermaid-\_r_32b\_-gradient);filter:drop-shadow( 1px 2px 2px rgba(185,185,185,1));}#chatgpt-mermaid-\_r_32b\_ [data-look="neo"].swimlane.cluster rect{filter:none;}#chatgpt-mermaid-\_r_32b\_ [data-look="neo"].node path{stroke:url(#chatgpt-mermaid-\_r_32b\_-gradient);stroke-width:1px;}#chatgpt-mermaid-\_r_32b\_ [data-look="neo"].node .outer-path{filter:drop-shadow( 1px 2px 2px rgba(185,185,185,1));}#chatgpt-mermaid-\_r_32b\_ [data-look="neo"].node .neo-line path{stroke:rgb(31, 78, 148);filter:none;}#chatgpt-mermaid-\_r_32b\_ [data-look="neo"].node circle{stroke:url(#chatgpt-mermaid-\_r_32b\_-gradient);filter:drop-shadow( 1px 2px 2px rgba(185,185,185,1));}#chatgpt-mermaid-\_r_32b\_ [data-look="neo"].node circle .state-start{fill:#000000;}#chatgpt-mermaid-\_r_32b\_ [data-look="neo"].icon-shape .icon{fill:url(#chatgpt-mermaid-\_r_32b\_-gradient);filter:drop-shadow( 1px 2px 2px rgba(185,185,185,1));}#chatgpt-mermaid-\_r_32b\_ [data-look="neo"].icon-shape .icon-neo path{stroke:url(#chatgpt-mermaid-\_r_32b\_-gradient);filter:drop-shadow( 1px 2px 2px rgba(185,185,185,1));}#chatgpt-mermaid-\_r_32b\_ .node text{font-size:14px;font-weight:600;letter-spacing:normal;fill:rgb(153, 206, 255);}#chatgpt-mermaid-\_r_32b\_ .edgeLabels text{font-size:13px;font-weight:600;letter-spacing:-0.08px;fill:rgb(153, 206, 255);}#chatgpt-mermaid-\_r_32b\_ .node tspan[font-weight="normal"],#chatgpt-mermaid-\_r_32b\_ .edgeLabels tspan[font-weight="normal"]{font-weight:600;}#chatgpt-mermaid-\_r_32b\_ .edgeLabel .label rect{opacity:1;rx:13px;ry:13px;fill:rgb(0, 14, 26);stroke:rgb(26, 62, 95);stroke-width:1px;}#chatgpt-mermaid-\_r_32b\_ .node rect,#chatgpt-mermaid-\_r_32b\_ .node circle,#chatgpt-mermaid-\_r_32b\_ .node ellipse,#chatgpt-mermaid-\_r_32b\_ .node polygon,#chatgpt-mermaid-\_r_32b\_ .node path{fill:rgb(0, 40, 77);stroke:rgba(255, 255, 255, 0.1);stroke-width:1px;}#chatgpt-mermaid-\_r_32b\_ .node rect{rx:16px;ry:16px;}#chatgpt-mermaid-\_r_32b\_ .mermaid-decision .label-container{fill:rgb(0, 14, 26);stroke:rgb(26, 62, 95);stroke-dasharray:2,2;}#chatgpt-mermaid-\_r_32b\_ .edgePaths .flowchart-link{stroke:rgb(175, 175, 175);stroke-width:1px;stroke-linecap:round;stroke-linejoin:round;}#chatgpt-mermaid-\_r_32b\_ .marker{fill:rgb(175, 175, 175);stroke:rgb(175, 175, 175);}#chatgpt-mermaid-\_r_32b\_ :root{--mermaid-font-family:-apple-system-body,ui-sans-serif,-apple-system,system-ui,"Segoe UI",Helvetica,"Apple Color Emoji",Arial,sans-serif,"Segoe UI Emoji","Segoe UI Symbol";}Manuscript graphIntroductionMethodologyExperimentsMotivation moduleResearch gap moduleContribution moduleVersion collectionIndependent AI chatOptional nested graphV1V2 — ActiveV3

There are now three independent dimensions:

| Dimension      | Representation | Responsibility                        |
| -------------- | -------------- | ------------------------------------- |
| Structural     | Graph          | Relationships between writing modules |
| Evolutionary   | Tabs           | Alternative versions within a module  |
| Conversational | Chat           | Module-specific AI interaction        |

The full manuscript is assembled using the active versions of its constituent modules and rendered as a PDF in the right-hand panel.

## **6. Core data model**

A simplified representation of the current design:

```
interface WritingModule {
  id: string;
  title: string;

  versions: ModuleVersion[];
  activeVersionId: string;

  chatId: string;
  subgraphId?: string;
}

interface ModuleVersion {
  id: string;
  latexSource: string;

  parentVersionId?: string;
  instruction?: string;

  author: "human" | "ai";
  createdAt: string;
}

interface WritingGraph {
  id: string;
  moduleIds: string[];

  edges: {
    source: string;
    target: string;
    type: "sequence" | "dependency";
  }[];
}
```

## **7. Current design decisions**

| Feature                  | Decision                               |
| ------------------------ | -------------------------------------- |
| Fundamental writing unit | Module                                 |
| Source format            | LaTeX                                  |
| Module organization      | Nested graphs                          |
| Alternative versions     | Tabs within each module                |
| Version activation       | Exactly one active version per module  |
| AI interaction           | Independent persistent chat per module |
| Modification             | Non-destructive                        |
| Decomposition            | AI-assisted semantic segmentation      |
| Output                   | Full manuscript PDF                    |
| Collaboration            | Single-user                            |

For now, only **Decomposition** and **Modification** are formally defined as core operators. Continuation, concatenation, merging and automatic polishing remain candidates for subsequent operator design.

The simplified data model also assumes that version history is preserved and that AI chats can retrieve relevant external context; these are proposed implementation decisions.

The key architectural refinement from our previous discussion is:

**The graph represents the evolution of manuscript structure, tabs represent the evolution of module content, and independent chats represent the evolution of writing decisions.**
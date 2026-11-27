// Minimal typings for @xmpp/xml (ltx elements); the package ships none.
declare module '@xmpp/xml' {
  import { EventEmitter } from 'node:events';

  export type Node = Element | string;

  export class Element {
    constructor(name: string, attrs?: Record<string, string | number | undefined | null>);
    name: string;
    attrs: Record<string, any>;
    children: Node[];
    parent: Element | null;
    is(name: string, xmlns?: string): boolean;
    getNS(): string | undefined;
    getChild(name: string, xmlns?: string): Element | undefined;
    getChildren(name: string, xmlns?: string): Element[];
    getChildElements(): Element[];
    getChildText(name: string, xmlns?: string): string | null;
    getText(): string;
    text(): string;
    attr(name: string): any;
    append(...nodes: (Node | null | undefined)[]): this;
    c(name: string, attrs?: Record<string, any>): Element;
    t(text: string): this;
    up(): Element;
    toString(): string;
  }

  export class Parser extends EventEmitter {
    root: Element | null;
    write(data: string): void;
    end(data?: string): void;
  }

  export function escapeXML(s: string): string;
  export function escapeXMLText(s: string): string;

  interface XmlFactory {
    (name: string, attrs?: Record<string, any> | null, ...children: (Node | null | undefined | false | (Node | null | undefined)[])[]): Element;
    escapeXML(s: string): string;
  }
  export const xml: XmlFactory;
  const _default: XmlFactory;
  export default _default;
}

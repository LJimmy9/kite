// JSX types for components compiled by @kite/compile. Reference them once in the app:
//   /// <reference types="@kite/compile/jsx" />
// and typecheck with `--jsx preserve`. Only what the compiler supports is typed, so unsupported attributes fail
// typechecking as well as the build.

declare global {
  namespace JSX {
    /** What a component returns. The compiler turns it into Ui calls; it is never a runtime value. */
    type Element = { readonly __kiteElement: true };
    interface ElementChildrenAttribute { children: {} }
    interface IntrinsicAttributes { key?: string | number }

    type Child = Element | string | number | boolean | null | undefined | Uint8Array
      | { readonly data: Uint8Array; readonly length: number; readonly offset?: number } | readonly Child[];

    interface KiteAttributes {
      /** Class names: a string literal, or literals chosen by conditions (`cond ? "a" : "b"`, `` `btn ${on ? "on" : ""}` ``). */
      class?: string;
      className?: string;
      /** Becomes a stable numeric Ui id (`id()` from @kite/compile/runtime gives the same number). */
      id?: string;
      /** Static inline styles: literal values only. */
      style?: { readonly [property: string]: string | number };
      /** Runs when the element is clicked; it receives no event object. */
      onClick?: () => unknown;
      disabled?: boolean;
      "aria-selected"?: boolean | "true" | "false";
      "aria-pressed"?: boolean | "true" | "false";
      /** Accepted for when screen-reader semantics arrive; nothing is drawn for them yet. */
      "aria-label"?: string;
      "aria-labelledby"?: string;
      "aria-describedby"?: string;
      "aria-expanded"?: boolean | "true" | "false";
      "aria-checked"?: boolean | "true" | "false";
      "aria-current"?: boolean | string;
      "aria-live"?: "off" | "polite" | "assertive";
      "aria-hidden"?: boolean | "true" | "false";
      role?: string;
      title?: string;
      tabIndex?: number;
      children?: Child;
    }
    interface AnchorAttributes extends KiteAttributes { href?: string; target?: string; rel?: string }
    interface ButtonAttributes extends KiteAttributes { type?: "button" | "submit" | "reset" }

    interface IntrinsicElements {
      div: KiteAttributes; section: KiteAttributes; header: KiteAttributes; footer: KiteAttributes; nav: KiteAttributes;
      main: KiteAttributes; article: KiteAttributes; aside: KiteAttributes; form: KiteAttributes; figure: KiteAttributes;
      figcaption: KiteAttributes; blockquote: KiteAttributes;
      ul: KiteAttributes; ol: KiteAttributes; li: KiteAttributes;
      table: KiteAttributes; thead: KiteAttributes; tbody: KiteAttributes; tfoot: KiteAttributes; tr: KiteAttributes;
      td: KiteAttributes; th: KiteAttributes;
      p: KiteAttributes; h1: KiteAttributes; h2: KiteAttributes; h3: KiteAttributes; h4: KiteAttributes; h5: KiteAttributes;
      h6: KiteAttributes; pre: KiteAttributes;
      span: KiteAttributes; strong: KiteAttributes; b: KiteAttributes; em: KiteAttributes; i: KiteAttributes;
      code: KiteAttributes; small: KiteAttributes; label: KiteAttributes; kbd: KiteAttributes; samp: KiteAttributes;
      mark: KiteAttributes; time: KiteAttributes; abbr: KiteAttributes; s: KiteAttributes; u: KiteAttributes;
      a: AnchorAttributes;
      button: ButtonAttributes;
    }
  }
}

export {};

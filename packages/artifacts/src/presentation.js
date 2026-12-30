export const tags = new Set(
  'article button div em fieldset footer form h1 h2 h3 h4 header hr input label legend li main ol p progress section small span strong textarea ul'.split(
    ' ',
  ),
);
export const stringProps = new Set(
  'id className title placeholder aria-label aria-describedby aria-pressed aria-hidden role htmlFor'.split(
    ' ',
  ),
);
// Inspection-only fields; never add these to the DOM attribute allowlist.
export const inspectionProps = {
  designId: { names: ['data-designId', 'data-design-id'], limit: 128 },
  designTitle: { names: ['data-designTitle', 'data-design-title'], limit: 200 },
};
export const boolProps = new Set('disabled checked readOnly required'.split(' '));
export const inputTypes = new Set(['text', 'checkbox', 'radio', 'number']);
export const buttonTypes = new Set(['button', 'submit', 'reset']);
export const events = ['click', 'change', 'submit'];
export const styleProps = new Set(
  'accentColor alignItems alignSelf backgroundColor border borderBottom borderColor borderRadius boxShadow color cursor display flex flexDirection flexGrow flexWrap fontFamily fontSize fontStyle fontWeight gap gridTemplateColumns height justifyContent letterSpacing lineHeight margin marginBlock marginBottom marginInline marginLeft marginRight marginTop maxWidth minHeight minWidth opacity overflow overflowWrap padding paddingBlock paddingBottom paddingInline paddingLeft paddingRight paddingTop textAlign textDecoration textTransform whiteSpace width'.split(
    ' ',
  ),
);
export const isStyleValue = (value) =>
  typeof value === 'string' && value.length <= 160 && !/url\s*\(|@import|\\/i.test(value);

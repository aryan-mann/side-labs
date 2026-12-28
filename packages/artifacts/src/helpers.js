// One registry for SDK sugar and the methods each helper needs. The compiler,
// virtual type generator, docs, and worker use the same opt-in conditions.
const helpers = {
  state: {
    useCounter: {
      methods: ['get', 'increment'],
      type: 'export function useCounter(key:string):[number,(delta?:number)=>Promise<boolean>,{loading:boolean;error:string|null}];',
    },
  },
  events: {
    subscribe: {
      methods: ['recent'],
      type: 'export function subscribe(handler:(event:{id:number;text:string})=>void,onError?:(error:Error)=>void):()=>void;',
    },
  },
};
export function availableHelpers(name, granted) {
  if (!Object.hasOwn(helpers, name)) return [];
  return Object.entries(helpers[name]).filter(([, descriptor]) =>
    descriptor.methods.every((key) => granted.includes(key)),
  );
}

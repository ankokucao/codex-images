export function validate(value, schema, path='arguments') {
  const fail = message => { throw Error(path+': '+message); };
  if(schema.type==='object') {
    if(!value || typeof value!=='object' || Array.isArray(value)) fail('必须为对象');
    for(const key of schema.required || []) if(!Object.hasOwn(value,key)) fail('缺少 '+key);
    for(const [key,item] of Object.entries(value)) {
      const child=schema.properties?.[key];
      if(child) validate(item,child,path+'.'+key);
      else if(schema.additionalProperties===false) fail('不支持参数 '+key);
      else if(typeof schema.additionalProperties==='object') validate(item,schema.additionalProperties,path+'.'+key);
    }
  } else if(schema.type==='array') {
    if(!Array.isArray(value)) fail('必须为数组');
    if(schema.maxItems!=null && value.length>schema.maxItems) fail('数组过长');
    value.forEach((item,index)=>validate(item,schema.items,path+'['+index+']'));
  } else if(schema.type==='integer') {
    if(!Number.isInteger(value)) fail('必须为整数');
    if(value<schema.minimum || value>schema.maximum) fail('超出范围');
  } else if(schema.type && typeof value!==schema.type) fail('类型应为 '+schema.type);
  if(schema.enum && !schema.enum.includes(value)) fail('不支持的值');
}

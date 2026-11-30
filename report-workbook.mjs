import { crc32 } from 'node:zlib';
import { escape } from './public/logic.mjs';

const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relationship = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRelationship = 'http://schemas.openxmlformats.org/package/2006/relationships';
const xml = text => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+text;

function storedZip(files) {
  let offset=0;
  const entries=[], directory=[];
  for(const [name,body] of Object.entries(files)) {
    const filename=Buffer.from(name),data=Buffer.from(xml(body)),crc=crc32(data);
    const local=Buffer.alloc(30),central=Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50,0);
    local.writeUInt16LE(20,4);
    local.writeUInt16LE(33,12);
    local.writeUInt32LE(crc,14);
    local.writeUInt32LE(data.length,18);
    local.writeUInt32LE(data.length,22);
    local.writeUInt16LE(filename.length,26);
    central.writeUInt32LE(0x02014b50,0);
    central.writeUInt16LE(20,4);
    central.writeUInt16LE(20,6);
    central.writeUInt16LE(33,14);
    central.writeUInt32LE(crc,16);
    central.writeUInt32LE(data.length,20);
    central.writeUInt32LE(data.length,24);
    central.writeUInt16LE(filename.length,28);
    central.writeUInt32LE(offset,42);
    entries.push(local,filename,data);
    directory.push(central,filename);
    offset+=local.length+filename.length+data.length;
  }
  const end=Buffer.alloc(22),count=Object.keys(files).length;
  end.writeUInt32LE(0x06054b50,0);
  end.writeUInt16LE(count,8);
  end.writeUInt16LE(count,10);
  end.writeUInt32LE(directory.reduce((n,part)=>n+part.length,0),12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...entries,...directory,end]);
}

function cell(value) {
  if(typeof value==='number' && Number.isFinite(value))return `<c><v>${value}</v></c>`;
  const text=escape(String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,'').slice(0,32767));
  return `<c t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
}

export function reportWorkbook({columns,rows}) {
  const values=[columns.map(column=>column.label),...rows.map(row=>columns.map(column=>row[column.key]))];
  if(values.length>1048576)throw Object.assign(Error('Narrow the report filters to export fewer than 1,048,576 rows.'),{status:422});
  const sheet=values.map((row,index)=>`<row r="${index+1}">${row.map(cell).join('')}</row>`).join('');
  return storedZip({
    '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/report.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels':`<Relationships xmlns="${packageRelationship}"><Relationship Id="workbook" Type="${relationship}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml':`<workbook xmlns="${spreadsheet}" xmlns:r="${relationship}"><sheets><sheet name="Report" sheetId="1" r:id="report"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':`<Relationships xmlns="${packageRelationship}"><Relationship Id="report" Type="${relationship}/worksheet" Target="worksheets/report.xml"/></Relationships>`,
    'xl/worksheets/report.xml':`<worksheet xmlns="${spreadsheet}"><sheetData>${sheet}</sheetData></worksheet>`
  });
}

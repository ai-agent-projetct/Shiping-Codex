const select=(...choices)=>({choices});
const check={type:'checkbox'};
const number={type:'number'};
export const integrationSpecs={
  outgoing_mail_servers:{
    columns:['Priority','Description','SMTP Server','Username','Connection Security','Status'],
    fields:{
      Description:{required:true},'From Filter':{},Priority:{...number,default:10},Active:{...check,default:true},Company:{},
      'SMTP Server':{required:true,default:'localhost'},'SMTP Port':{...number,default:25},
      'Authenticate with':select('Username','SSL Certificate'),'Connection Security':{...select('None','TLS (STARTTLS)','SSL/TLS'),default:'None'},
      Username:{},'Credential key':{}
    }
  },
  incoming_mail_servers:{
    columns:['Name','Server Type','Server Name','Port','Username','Last Fetch Date','Status'],
    fields:{
      Name:{required:true},'Server Type':{...select('POP Server','IMAP Server','Local Server'),default:'Local Server'},'Server Name':{},Port:number,
      'SSL/TLS':check,Username:{},'Credential key':{},'Create a New Record':select('Inbox message'),Company:{},Active:{...check,default:true}
    },
    tabs:{'Server & Login':['Name','Server Type','Server Name','Port','SSL/TLS','Username','Credential key'],'Advanced':['Create a New Record','Company','Active']}
  },
  email_templates:{
    columns:['Name','Applies to','Subject','From','To (Emails)','To (Partners)','Report Filename'],
    fields:{
      Name:{required:true},'Applies to':{},Subject:{required:true},Body:{type:'textarea',required:true},
      From:{},'Default recipients':check,'To (Emails)':{},'To (Partners)':{},Cc:{},'Reply To':{},'Scheduled Send Date':{type:'datetime-local'},
      Language:{},'Outgoing Mail Server':{},'Auto Delete':check,'Optional report to print and attach':select('Record Details','Journal Items'),'Report Filename':{}
    },
    tabs:{Content:['Body'],'Email Configuration':['From','Default recipients','To (Emails)','To (Partners)','Cc','Reply To','Scheduled Send Date'],
      'Advanced Settings':['Language','Outgoing Mail Server','Auto Delete','Optional report to print and attach','Report Filename'],'Dynamic Placeholder Generator':[]}
  }
};

export const paymentProviders=[
  {id:'wire',name:'Wire Transfer',description:'Provide bank transfer instructions for an invoice.',supported:true},
  {id:'test',name:'Test',description:'Simulate a payment result for a local test invoice.',supported:true},
  ...['SEPA Direct Debit','Adyen','Alipay','Authorize.net','Buckaroo','Mollie','Ogone','PayPal','PayU Latam','PayUmoney'].map(name=>({id:name,name,description:'Provider adapter required.',supported:false}))
];

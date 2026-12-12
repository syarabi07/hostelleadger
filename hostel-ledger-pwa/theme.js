/* Theme: system / light / dark, saved separately from ledger data */
(function(){var K='hostelLedgerTheme',mq=matchMedia('(prefers-color-scheme: dark)'),de=document.documentElement;
function pref(){try{return localStorage.getItem(K)||'system'}catch(e){return 'system'}}
function apply(p){var d=p==='dark'||(p!=='light'&&mq.matches);de.dataset.theme=d?'dark':'light';var m=document.querySelector('meta[name=theme-color]');if(m)m.content=d?'#0c0c0c':'#ffffff'}
window.hlTheme={get:pref,set:function(p){try{localStorage.setItem(K,p)}catch(e){}apply(p)}};
apply(pref());
mq.addEventListener('change',function(){if(pref()==='system')apply('system')});
addEventListener('beforeprint',function(){de.dataset.theme='light'});addEventListener('afterprint',function(){apply(pref())});
})();

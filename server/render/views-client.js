(function(){'use strict';var w=window,d=document,A='data-help-view-open',SRC=__OV_VIEWS_SRC__,stop=null;
function ref(){var m=d.getElementById('main'),s=(m&&m.getAttribute(A))||'',a=s.indexOf(':'),b=a<0?-1:s.indexOf(':',a+1);if(a<=0||b<=a+1||b>=s.length-1)return null;return {service:s.slice(0,a),kind:s.slice(a+1,b),id:s.slice(b+1),site:'help'};}
function end(){var s=stop;stop=null;if(s)s();}
function load(){var n=d.getElementById('ov-views-loader'),s=n&&!/^data:/.test(n.getAttribute('src')||'')?n:d.getElementById('help-views-loader');if(!s){s=d.createElement('script');s.id=n?'help-views-loader':'ov-views-loader';s.async=true;s.src=SRC;d.head.appendChild(s);}if(!s.helpViews){s.helpViews=1;s.addEventListener('load',function(){start(false);});}}
function start(fresh){if(fresh)end();if(stop)return;var r=ref();if(!r)return;var V=w.OpenVibeViews;if(!V||typeof V.open!=='function'){load();return;}var s=V.open(r);stop=typeof s==='function'?s:null;}
d.addEventListener('ov:boost:load',function(){start(true);});
w.addEventListener('pagehide',end,true);
w.addEventListener('pageshow',function(e){if(e&&e.persisted)start(true);});
if(d.readyState==='loading')d.addEventListener('DOMContentLoaded',function(){start(false);});else start(false);
})();

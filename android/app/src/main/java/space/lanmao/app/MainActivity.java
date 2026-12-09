package space.lanmao.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.ServiceWorkerClientCompat;
import androidx.webkit.ServiceWorkerControllerCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import org.json.JSONObject;

public class MainActivity extends Activity {
 private static final String HOME="https://lanmaospace.pages.dev/";
 private static final int PICK_FILE=41,SAVE_FILE=42,REQ_NOTIFY_PERMISSION=43;
 private static final String CRASH_PREFS="lanmao_crash_diag",CRASH_KEY="last_trace";
 private static volatile boolean foreground=false;
 private static volatile boolean crashHandlerInstalled=false;

 public static boolean isForeground(){return foreground;}

 private static final class Api30 {
  static boolean setLightBars(Window window,boolean dark){
   if(Build.VERSION.SDK_INT<30||window==null)return false;
   WindowInsetsController wic=window.getInsetsController();
   if(wic==null)return false;
   int lightBars=WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS|WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
   wic.setSystemBarsAppearance(dark?0:lightBars,lightBars);
   return true;
  }
 }

 private WebView webView;
 private OfflineAssetResolver assetResolver;
 private ValueCallback<Uri[]> fileCallback;
 private OutputStream output;
 private String saveId;
 private long expected,received;
 private JavaScriptReplyProxy reply;
 private boolean bridgeReady;
 private BroadcastReceiver pauseReceiver;
 private boolean notificationPrompted=false;

 private boolean ambientPlaying=false;
 private String ambientLabel="";
 private boolean focusRunning=false;
 private String focusMode="focus";
 private long focusEndTime=0L;
 private boolean focusSound=true;
 private String focusLabel="";
 private boolean foregroundServicePending=false;

 private void note(String text){Toast.makeText(this,text,Toast.LENGTH_LONG).show();}
 private boolean trusted(Uri u){return u!=null&&"https".equals(u.getScheme())&&"lanmaospace.pages.dev".equals(u.getHost())&&(u.getPort()==-1||u.getPort()==443);}
 private void external(Uri uri){
  String scheme=uri.getScheme();
  if(!"https".equals(scheme)&&!"mailto".equals(scheme)&&!"mqqwpa".equals(scheme)&&!"mqq".equals(scheme)){note("此链接不受支持。");return;}
  try{startActivity(new Intent(Intent.ACTION_VIEW,uri));}catch(Exception e){note("没有可打开此链接的应用。");}
 }
 private boolean navigate(Uri uri){if(trusted(uri))return false;external(uri);return true;}
 private void installCrashRecorder(){
  if(crashHandlerInstalled)return;
  crashHandlerInstalled=true;
  final Context appCtx=getApplicationContext();
  final Thread.UncaughtExceptionHandler prev=Thread.getDefaultUncaughtExceptionHandler();
  Thread.setDefaultUncaughtExceptionHandler((thread,throwable)->{
   try{
    StringBuilder sb=new StringBuilder();
    sb.append(throwable.getClass().getName());
    String msg=throwable.getMessage();
    if(msg!=null&&!msg.isEmpty())sb.append(": ").append(msg);
    StackTraceElement[] frames=throwable.getStackTrace();
    int limit=Math.min(frames.length,8);
    for(int i=0;i<limit;i++){
     sb.append("\n  at ").append(frames[i]);
    }
    Throwable cause=throwable.getCause();
    if(cause!=null){
     sb.append("\nCaused by: ").append(cause.getClass().getName());
     if(cause.getMessage()!=null)sb.append(": ").append(cause.getMessage());
    }
    appCtx.getSharedPreferences(CRASH_PREFS,Context.MODE_PRIVATE).edit().putString(CRASH_KEY,sb.toString()).commit();
   }catch(Throwable ignored){}
   if(prev!=null)prev.uncaughtException(thread,throwable);
  });
 }
 private void showLastCrashIfAny(){
  try{
   SharedPreferences prefs=getSharedPreferences(CRASH_PREFS,Context.MODE_PRIVATE);
   String trace=prefs.getString(CRASH_KEY,null);
   if(trace==null||trace.isEmpty())return;
   prefs.edit().remove(CRASH_KEY).apply();
   new AlertDialog.Builder(this)
    .setTitle("上次启动发生异常")
    .setMessage(trace)
    .setPositiveButton("复制日志",(d,w)->{
     try{
      ClipboardManager cm=(ClipboardManager)getSystemService(Context.CLIPBOARD_SERVICE);
      if(cm!=null){
       cm.setPrimaryClip(ClipData.newPlainText("lanmao-crash",trace));
       note("异常日志已复制。");
      }
     }catch(Throwable ignored){}
    })
    .setNegativeButton("关闭",null)
    .show();
  }catch(Throwable ignored){}
 }
 private boolean isSystemNight(){
  try{
   int mask=getResources().getConfiguration().uiMode&Configuration.UI_MODE_NIGHT_MASK;
   return mask==Configuration.UI_MODE_NIGHT_YES;
  }catch(Throwable ignored){
   return false;
  }
 }
 private void applySystemBars(boolean dark,String hexBg){
  try{
   int fallback=dark?Color.rgb(29,29,31):Color.rgb(251,251,253);
   int barColor=fallback;
   if(hexBg!=null&&hexBg.matches("#[0-9a-fA-F]{6}")){
    try{barColor=Color.parseColor(hexBg);}catch(IllegalArgumentException ignored){}
   }
   int darkFallback=Color.rgb(29,29,31);
   if(Build.VERSION.SDK_INT>=23)getWindow().setStatusBarColor(barColor);
   else getWindow().setStatusBarColor(darkFallback);
   if(Build.VERSION.SDK_INT>=26)getWindow().setNavigationBarColor(barColor);
   else getWindow().setNavigationBarColor(darkFallback);
   boolean applied=false;
   if(Build.VERSION.SDK_INT>=30){
    try{applied=Api30.setLightBars(getWindow(),dark);}catch(Throwable ignored){}
   }
   if(!applied){
    @SuppressWarnings("deprecation") View decor=getWindow().getDecorView();
    if(decor!=null){
     @SuppressWarnings("deprecation") int flags=decor.getSystemUiVisibility();
     if(Build.VERSION.SDK_INT>=23){
      if(dark)flags&=~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
      else flags|=View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
     }
     if(Build.VERSION.SDK_INT>=26){
      if(dark)flags&=~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
      else flags|=View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
     }
     @SuppressWarnings("deprecation") int updated=flags;
     decor.setSystemUiVisibility(updated);
    }
   }
  }catch(Throwable ignored){}
 }
 @Override @SuppressLint("SetJavaScriptEnabled") protected void onCreate(Bundle state){
  super.onCreate(state);
  installCrashRecorder();
  assetResolver=new OfflineAssetResolver(this);
  // 保留系统状态栏与手势区，由系统处理真实边缘间距，避免 WebView 内容被遮挡。
  webView=new WebView(this);setContentView(webView);
  applySystemBars(isSystemNight(),null);
  WebSettings settings=webView.getSettings();
  settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);
  settings.setAllowFileAccess(false);settings.setAllowContentAccess(true);
  settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
  settings.setMediaPlaybackRequiresUserGesture(false);
  settings.setUseWideViewPort(true);settings.setLoadWithOverviewMode(true);
  settings.setSupportZoom(true);settings.setBuiltInZoomControls(true);settings.setDisplayZoomControls(false);
  try{
   if(WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)
      &&WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)){
    ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(new ServiceWorkerClientCompat(){
     @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest request){
      try{return assetResolver.shouldInterceptRequest(request);}catch(Throwable ignored){return null;}
     }
    });
   }
  }catch(Throwable ignored){}
  bridgeReady=WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
  if(bridgeReady){
   WebViewCompat.addWebMessageListener(webView,"LanmaoFiles",Collections.singleton("https://lanmaospace.pages.dev"),(view,message,origin,mainFrame,proxy)->{
    if(!mainFrame||!trusted(origin)||!trusted(Uri.parse(view.getUrl()==null?"":view.getUrl())))return;
    receive(message.getData(),proxy);
   });
   try{
    WebViewCompat.addWebMessageListener(webView,"LanmaoNative",Collections.singleton("https://lanmaospace.pages.dev"),(view,message,origin,mainFrame,proxy)->{
     if(!mainFrame||!trusted(origin)||!trusted(Uri.parse(view.getUrl()==null?"":view.getUrl())))return;
     receiveNativeMessage(message.getData());
    });
   }catch(Throwable ignored){}
  }
  registerPauseReceiver();
  webView.setWebViewClient(new WebViewClient(){
   @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request){
    try{
     WebResourceResponse res=assetResolver.shouldInterceptRequest(request);
     if(res!=null)return res;
    }catch(Throwable ignored){}
    return super.shouldInterceptRequest(view,request);
   }
   @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){return navigate(request.getUrl());}
   @Override @SuppressWarnings("deprecation") public boolean shouldOverrideUrlLoading(WebView view,String url){return navigate(Uri.parse(url));}
   @Override public void onPageStarted(WebView view,String url,android.graphics.Bitmap icon){if(saveId!=null)abortSave("页面已切换，保存已停止；请检查是否留下未完整文件。");}
   @Override public void onPageFinished(WebView view,String url){
    if(!bridgeReady||!trusted(Uri.parse(url)))return;
    injectAssetScript(view,"download.js","导出组件加载失败，请使用系统浏览器。");
    injectAssetScript(view,"native-bridge.js",null);
   }
  });
  webView.setWebChromeClient(new WebChromeClient(){
   @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params){
    if(!trusted(Uri.parse(view.getUrl()==null?"":view.getUrl()))){callback.onReceiveValue(null);return true;}
    if(fileCallback!=null)fileCallback.onReceiveValue(null);fileCallback=callback;
    // Build a real document-picker intent: WebView accept lists can contain
    // comma-separated extensions which some Android pickers reject as a MIME type.
    Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT);
    intent.addCategory(Intent.CATEGORY_OPENABLE);intent.setType("*/*");
    ArrayList<String> types=new ArrayList<>();
    String[] accepts=params.getAcceptTypes();
    if(accepts!=null)for(String group:accepts){
     if(group==null)continue;
     for(String raw:group.split(",")){
      String type=raw.trim().toLowerCase(java.util.Locale.ROOT);
      if(type.startsWith("."))type=android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.substring(1));
      if(type!=null&&type.matches("[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+*-]+")&&!types.contains(type))types.add(type);
     }
    }
    if(types.size()==1)intent.setType(types.get(0));
    else if(types.size()>1)intent.putExtra(Intent.EXTRA_MIME_TYPES,types.toArray(new String[0]));
    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE);
    try{startActivityForResult(intent,PICK_FILE);}
    catch(android.content.ActivityNotFoundException missing){
     // Some vendor ROMs omit DocumentsUI but still provide a GET_CONTENT picker.
     intent.setAction(Intent.ACTION_GET_CONTENT);
     try{startActivityForResult(intent,PICK_FILE);}
     catch(Exception e){fileCallback.onReceiveValue(null);fileCallback=null;note("系统文件选择器不可用，请启用系统“文件”应用，或使用浏览器导入。");}
    }
    catch(Exception e){fileCallback.onReceiveValue(null);fileCallback=null;note("无法打开系统文件选择器，请使用浏览器导入。");}
    return true;
   }
  });
  webView.setDownloadListener((url,agent,disposition,mime,length)->{
   if(url.startsWith("blob:")){
    if(bridgeReady&&trusted(Uri.parse(webView.getUrl()==null?"":webView.getUrl()))&&url.startsWith("blob:https://lanmaospace.pages.dev/"))
     webView.evaluateJavascript("window.LanmaoExport&&window.LanmaoExport.start("+JSONObject.quote(url)+")",null);
    else note("当前系统 WebView 不支持文件导出，请更新 WebView 或使用系统浏览器。");
   }else external(Uri.parse(url));
  });
  webView.loadUrl(HOME);
  showLastCrashIfAny();
 }
 private void injectAssetScript(WebView view,String assetName,String errorNotice){
  try(InputStream in=getAssets().open(assetName);ByteArrayOutputStream bytes=new ByteArrayOutputStream()){
   byte[] b=new byte[4096];int n;while((n=in.read(b))!=-1)bytes.write(b,0,n);
   view.evaluateJavascript(bytes.toString("UTF-8"),null);
  }catch(Exception e){
   if(errorNotice!=null)note(errorNotice);
  }
 }
 private void registerPauseReceiver(){
  try{
   pauseReceiver=new BroadcastReceiver(){
    @Override public void onReceive(Context context,Intent intent){
     ambientPlaying=false;focusRunning=false;focusEndTime=0L;
     if(webView!=null){
      webView.evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.pauseFromNotification()",null);
     }
    }
   };
   IntentFilter filter=new IntentFilter(LanmaoForegroundService.ACTION_INTERNAL_PAUSE_BROADCAST);
   if(Build.VERSION.SDK_INT>=33){
    registerReceiver(pauseReceiver,filter,Context.RECEIVER_NOT_EXPORTED);
   }else{
    registerReceiver(pauseReceiver,filter);
   }
  }catch(Throwable ignored){
   pauseReceiver=null;
  }
 }
 private void receiveNativeMessage(String raw){
  if(raw==null||raw.length()>10000)return;
  try{
   JSONObject m=new JSONObject(raw);
   String type=m.optString("type","");
   if("theme".equals(type)){
    boolean dark=m.optBoolean("dark",isSystemNight());
    String bg=m.optString("bg","");
    runOnUiThread(()->applySystemBars(dark,bg));
   }else if("focus".equals(type)){
    boolean running=m.optBoolean("running",false);
    String mode=m.optString("mode","focus");
    long endTime=m.optLong("endTime",0L);
    boolean sound=m.optBoolean("sound",true);
    String label=m.optString("label","");
    runOnUiThread(()->{
     focusRunning=running;
     focusMode=mode;
     focusEndTime=endTime;
     focusSound=sound;
     focusLabel=label;
     if(focusRunning){
      requestNotificationPermissionOnce();
      FocusAlarmReceiver.schedule(this,focusEndTime,focusMode,focusSound,focusLabel);
     }else{
      FocusAlarmReceiver.cancel(this);
     }
     syncForegroundService();
    });
   }else if("ambient".equals(type)){
    boolean playing=m.optBoolean("playing",false);
    String label=m.optString("label","");
    runOnUiThread(()->{
     ambientPlaying=playing;
     ambientLabel=label;
     if(ambientPlaying)requestNotificationPermissionOnce();
     syncForegroundService();
    });
   }
  }catch(Throwable ignored){}
 }
 private void syncForegroundService(){
  try{
   if(ambientPlaying||focusRunning){
    Intent service=new Intent(this,LanmaoForegroundService.class);
    service.setAction(LanmaoForegroundService.ACTION_UPDATE);
    service.putExtra(LanmaoForegroundService.EXTRA_AMBIENT_PLAYING,ambientPlaying);
    service.putExtra(LanmaoForegroundService.EXTRA_AMBIENT_LABEL,ambientLabel);
    service.putExtra(LanmaoForegroundService.EXTRA_FOCUS_RUNNING,focusRunning);
    service.putExtra(LanmaoForegroundService.EXTRA_FOCUS_MODE,focusMode);
    service.putExtra(LanmaoForegroundService.EXTRA_FOCUS_END_TIME,focusEndTime);
    service.putExtra(LanmaoForegroundService.EXTRA_FOCUS_SOUND,focusSound);
    service.putExtra(LanmaoForegroundService.EXTRA_FOCUS_LABEL,focusLabel);
    if(LanmaoForegroundService.isRunning()){
     startService(service);
    }else if(Build.VERSION.SDK_INT>=26){
     if(foreground){
      foregroundServicePending=true;
      startForegroundService(service);
     }
    }else{
     startService(service);
    }
   }else if(LanmaoForegroundService.isRunning()||foregroundServicePending){
    Intent stop=new Intent(this,LanmaoForegroundService.class);
    stop.setAction(LanmaoForegroundService.ACTION_STOP);
    startService(stop);
    foregroundServicePending=false;
   }
  }catch(Throwable ignored){}
 }
 private void requestNotificationPermissionOnce(){
  try{
   if(Build.VERSION.SDK_INT>=33&&!notificationPrompted){
    notificationPrompted=true;
    if(checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){
     requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},REQ_NOTIFY_PERMISSION);
    }
   }
  }catch(Throwable ignored){}
 }
 @Override protected void onResume(){
  super.onResume();
  foreground=true;
  if((ambientPlaying||focusRunning)&&!LanmaoForegroundService.isRunning()){
   syncForegroundService();
  }
  try{
   if(webView!=null){
    webView.onResume();
    webView.evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.syncTheme()",null);
   }
  }catch(Throwable ignored){}
 }
 @Override protected void onPause(){
  foreground=false;
  super.onPause();
 }
 @Override public void onConfigurationChanged(Configuration newConfig){
  super.onConfigurationChanged(newConfig);
  try{
   if(webView!=null){
    webView.evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.syncTheme()",null);
   }else{
    applySystemBars(isSystemNight(),null);
   }
  }catch(Throwable ignored){}
 }
 private void respond(String type){
  if(reply==null||saveId==null)return;
  try{JSONObject m=new JSONObject();m.put("type",type);m.put("id",saveId);reply.postMessage(m.toString());}catch(Exception ignored){}
 }
 private void receive(String raw,JavaScriptReplyProxy proxy){
  if(raw==null||raw.length()>100000)return;
  try{
   JSONObject m=new JSONObject(raw);String type=m.getString("type"),id=m.getString("id");
   if("begin".equals(type)){
    if(saveId!=null)return;
    long size=m.getLong("size");if(size<0||size>64L*1024*1024)return;
    saveId=id;expected=size;received=0;reply=proxy;
    String name=m.optString("name","lanmao-export.bin").replaceAll("[\\\\/\\p{Cntrl}]","_");
    if(name.length()>160)name=name.substring(0,160);
    Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT);intent.addCategory(Intent.CATEGORY_OPENABLE);
    intent.setType("application/octet-stream");intent.putExtra(Intent.EXTRA_TITLE,name);
    startActivityForResult(intent,SAVE_FILE);return;
   }
   if(!id.equals(saveId))return;
   if("chunk".equals(type)){
    if(output==null||m.getLong("offset")!=received)throw new Exception();
    byte[] bytes=Base64.decode(m.getString("data"),Base64.NO_WRAP);
    if(bytes.length>65536||received+bytes.length>expected)throw new Exception();
    output.write(bytes);received+=bytes.length;respond("ack");
   }else if("end".equals(type)){
    if(output==null||received!=expected)throw new Exception();
    output.close();output=null;respond("done");clearSave();note("文件已保存到所选位置。");
   }else if("abort".equals(type))abortSave("保存已停止，请检查是否留下未完整文件。");
  }catch(Exception e){abortSave("保存失败，请检查是否留下未完整文件，并重新导出。");}
 }
 private void clearSave(){saveId=null;reply=null;expected=0;received=0;}
 private void abortSave(String message){try{if(output!=null)output.close();}catch(Exception ignored){}output=null;respond("error");clearSave();note(message);}
 @Override protected void onActivityResult(int request,int result,Intent data){
  super.onActivityResult(request,result,data);
  if(request==PICK_FILE&&fileCallback!=null){
   Uri[] values=WebChromeClient.FileChooserParams.parseResult(result,data);
   ArrayList<Uri> safe=new ArrayList<>();if(values!=null)for(Uri u:values)if("content".equals(u.getScheme()))safe.add(u);
   fileCallback.onReceiveValue(safe.isEmpty()?null:safe.toArray(new Uri[0]));fileCallback=null;
  }else if(request==SAVE_FILE&&saveId!=null){
   if(result!=RESULT_OK||data==null||data.getData()==null){respond("cancel");clearSave();return;}
   try{output=getContentResolver().openOutputStream(data.getData());if(output==null)throw new Exception();respond("ready");}
   catch(Exception e){abortSave("无法写入所选位置，请重新选择。");}
  }
 }
 @Override @SuppressWarnings("deprecation") public void onBackPressed(){
  webView.evaluateJavascript("(function(){var d=document.querySelector('dialog[open]');if(d){d.close();return true;}if(document.body&&document.body.classList.contains('focus-zen-active')){var z=document.getElementById('focus-zen-close');if(z){z.click();return true;}}var p=document.getElementById('pomodoro-panel');if(p&&!p.hidden){document.getElementById('pomodoro-close').click();return true;}var drawer=document.querySelector('.reader-drawer:not([hidden])');if(drawer){drawer.hidden=true;var b=document.getElementById('reader-backdrop');if(b)b.hidden=true;return true;}var vr=document.getElementById('view-reader');if(vr&&!vr.hidden){var back=document.getElementById('btn-back-shelf');if(back){back.click();return true;}}return false;})()",value->{if(!"true".equals(value)){if(webView.canGoBack())webView.goBack();else finish();}});
 }
 @Override public boolean dispatchKeyEvent(android.view.KeyEvent event){
  if(event.getAction()==android.view.KeyEvent.ACTION_DOWN){
   int code=event.getKeyCode();
   if(code==android.view.KeyEvent.KEYCODE_VOLUME_DOWN||code==android.view.KeyEvent.KEYCODE_VOLUME_UP){
    String keyName=(code==android.view.KeyEvent.KEYCODE_VOLUME_DOWN)?"VolumeDown":"VolumeUp";
    webView.evaluateJavascript("(function(){if(window.__lanmaoVolumeKey){return window.__lanmaoVolumeKey('"+keyName+"');}return false;})()",value->{});
   }
  }
  return super.dispatchKeyEvent(event);
 }
 @Override protected void onDestroy(){
  foreground=false;
  if(pauseReceiver!=null){
   try{unregisterReceiver(pauseReceiver);}catch(Throwable ignored){}
   pauseReceiver=null;
  }
  if(isFinishing()){
   if(LanmaoForegroundService.isRunning()||foregroundServicePending){
    try{
     Intent stop=new Intent(this,LanmaoForegroundService.class);
     stop.setAction(LanmaoForegroundService.ACTION_STOP);
     startService(stop);
    }catch(Throwable ignored){
     if(LanmaoForegroundService.isForegroundPromoted()){
      try{stopService(new Intent(this,LanmaoForegroundService.class));}catch(Throwable ignored2){}
     }
    }
    foregroundServicePending=false;
   }
  }
  if(fileCallback!=null)fileCallback.onReceiveValue(null);
  try{if(output!=null)output.close();}catch(Exception ignored){}
  if(webView!=null)webView.destroy();super.onDestroy();
 }
}

package space.lanmao.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.view.Window;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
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
import java.util.HashMap;
import java.util.Locale;
import org.json.JSONObject;

public class MainActivity extends Activity {
 private static final String ORIGIN="https://lanmaospace-app.pages.dev";
 private static final String APP_UA_TOKEN=" LanmaoAndroidApp/1.3";
 private static final int TAB_HOME=0,TAB_READER=1,TAB_STUDY=2,TAB_SPACE=3,TAB_COUNT=4;
 private static final String[] TAB_URLS={
  "https://lanmaospace-app.pages.dev/desk",
  "https://lanmaospace-app.pages.dev/reader",
  "https://lanmaospace-app.pages.dev/study/",
  "https://lanmaospace-app.pages.dev/space"
 };
 private static final String[] TAB_LABELS={"书房","阅读","专注","我的"};
 private static final int[] TAB_ICONS={
  R.drawable.ic_nav_home,
  R.drawable.ic_nav_reader,
  R.drawable.ic_nav_focus,
  R.drawable.ic_nav_space
 };
 private static final int PICK_FILE=41,SAVE_FILE=42,REQ_NOTIFY_PERMISSION=43;
 private static final String CRASH_PREFS="lanmao_crash_diag",CRASH_KEY="last_trace";
 private static volatile boolean foreground=false;
 private static volatile boolean crashHandlerInstalled=false;

 public static boolean isForeground(){return foreground;}
 boolean isCurrentDark(){return currentDark;}
 private String getAppVersionName(){return AppUpdateChecker.getInstalledVersionName(this);}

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

 private OfflineAssetResolver assetResolver;
 private final HashMap<String,String> bridgeScripts=new HashMap<>();
 private LinearLayout rootLayout;
 private FrameLayout webContainer;
 private ProgressBar progressBar;
 private LinearLayout bottomBarWrap;
 private View bottomDivider;
 private LinearLayout bottomBar;
 private final LinearLayout[] navItems=new LinearLayout[5];
 private final ImageView[] navIcons=new ImageView[5];
 private final TextView[] navTexts=new TextView[5];

 private final WebView[] tabViews=new WebView[TAB_COUNT];
 private final boolean[] tabDark=new boolean[TAB_COUNT];
 private final String[] tabBg=new String[TAB_COUNT];
 private final boolean[] tabThemeKnown=new boolean[TAB_COUNT];
 private final boolean[] tabHideChrome=new boolean[TAB_COUNT];
 private final boolean[] tabAmbientPlaying=new boolean[TAB_COUNT];
 private final String[] tabAmbientLabel=new String[TAB_COUNT];
 private final boolean[] tabSignedIn=new boolean[TAB_COUNT];
 private final String[] pendingScrollId=new String[TAB_COUNT];

 private int activeTab=TAB_HOME;
 private int focusOwnerTab=-1;
 private int lastAmbientTab=-1;
 private int saveTab=-1;
 private boolean keyboardVisible=false;
 private boolean currentDark=false;
 private boolean pendingSpotlight=false;
 private Dialog moreDialog;
 private ViewTreeObserver.OnGlobalLayoutListener keyboardLayoutListener;

 private ValueCallback<Uri[]> fileCallback;
 private OutputStream output;
 private String saveId;
 private boolean savePickerOpen;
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

 private int dp(int value){
  return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP,value,getResources().getDisplayMetrics()));
 }
 private void note(String text){Toast.makeText(this,text,Toast.LENGTH_LONG).show();}
 private boolean trusted(Uri u){
  return u!=null&&"https".equals(u.getScheme())&&"lanmaospace-app.pages.dev".equals(u.getHost())&&(u.getPort()==-1||u.getPort()==443);
 }
 private WebView activeWebView(){
  return activeTab>=0&&activeTab<TAB_COUNT?tabViews[activeTab]:null;
 }
 private void external(Uri uri){
  String scheme=uri.getScheme();
  if(!"https".equals(scheme)&&!"mailto".equals(scheme)&&!"mqqwpa".equals(scheme)&&!"mqq".equals(scheme)){
   note("此链接不受支持。");return;
  }
  try{startActivity(new Intent(Intent.ACTION_VIEW,uri));}catch(Exception e){note("没有可打开此链接的应用。");}
 }
 private static String normalizePath(String rawPath){
  if(rawPath==null||rawPath.isEmpty())return "/";
  String p=rawPath.endsWith(".html")?rawPath.substring(0,rawPath.length()-5):rawPath;
  if(p.length()>1&&p.endsWith("/"))p=p.substring(0,p.length()-1);
  if("/index".equals(p))return "/";
  if("/study/index".equals(p))return "/study";
  if("/tools/index".equals(p))return "/tools";
  return p.isEmpty()?"/":p;
 }
 private static boolean isLoginPath(String rawPath){
  return "/login".equals(normalizePath(rawPath));
 }
 private static boolean isOfflinePath(String rawPath){
  return "/offline".equals(normalizePath(rawPath));
 }
 private static int routeToTab(String rawPath){
  String p=normalizePath(rawPath);
  if("/desk".equals(p))return TAB_HOME;
  if("/reader".equals(p))return TAB_READER;
  if("/study".equals(p))return TAB_STUDY;
  if("/space".equals(p)||"/account".equals(p)||"/profile".equals(p)||"/memo".equals(p))return TAB_SPACE;
  return -1;
 }
 private boolean hasAnySignedInTab(){
  for(int i=0;i<TAB_COUNT;i++){
   if(tabSignedIn[i])return true;
  }
  return false;
 }
 private boolean navigate(int sourceTab,Uri uri){
  if(!trusted(uri)){external(uri);return true;}
  String path=uri.getPath();
  if(isLoginPath(path))return false;
  int targetTab=routeToTab(path);
  if(targetTab!=-1&&targetTab!=sourceTab){
   openInTab(targetTab,uri.toString(),uri.getFragment(),uri.getQuery());
   return true;
  }
  return false;
 }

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
    for(int i=0;i<limit;i++)sb.append("\n  at ").append(frames[i]);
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
   currentDark=dark;
   int fallback=dark?Color.rgb(29,29,31):Color.rgb(251,251,253);
   int barColor=fallback;
   if(hexBg!=null&&hexBg.matches("#[0-9a-fA-F]{6}")){
    try{barColor=Color.parseColor(hexBg);}catch(IllegalArgumentException ignored){}
   }
   boolean barShown=bottomBarWrap!=null&&bottomBarWrap.getVisibility()==View.VISIBLE;
   int navColor=barShown?(dark?Color.rgb(28,28,30):Color.rgb(251,251,253)):barColor;
   int darkFallback=Color.rgb(29,29,31);
   if(Build.VERSION.SDK_INT>=23)getWindow().setStatusBarColor(barColor);
   else getWindow().setStatusBarColor(darkFallback);
   if(Build.VERSION.SDK_INT>=26)getWindow().setNavigationBarColor(navColor);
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
   applyBottomBarTheme(dark);
  }catch(Throwable ignored){}
 }

 private void buildShellUi(){
  rootLayout=new LinearLayout(this);
  rootLayout.setOrientation(LinearLayout.VERTICAL);
  rootLayout.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.MATCH_PARENT));

  webContainer=new FrameLayout(this);
  LinearLayout.LayoutParams containerLp=new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,0,1f);
  rootLayout.addView(webContainer,containerLp);

  progressBar=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);
  progressBar.setMax(100);
  progressBar.setVisibility(View.GONE);
  progressBar.setProgressTintList(ColorStateList.valueOf(Color.rgb(0,113,227)));
  progressBar.setProgressBackgroundTintList(ColorStateList.valueOf(Color.TRANSPARENT));
  FrameLayout.LayoutParams progLp=new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,Math.max(2,dp(2)),Gravity.TOP);
  webContainer.addView(progressBar,progLp);

  bottomBarWrap=new LinearLayout(this);
  bottomBarWrap.setOrientation(LinearLayout.VERTICAL);
  bottomBarWrap.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.WRAP_CONTENT));

  bottomDivider=new View(this);
  bottomDivider.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,1));
  bottomBarWrap.addView(bottomDivider);

  bottomBar=new LinearLayout(this);
  bottomBar.setOrientation(LinearLayout.HORIZONTAL);
  bottomBar.setGravity(Gravity.CENTER_VERTICAL);
  bottomBar.setPadding(dp(6),dp(4),dp(6),dp(4));
  bottomBarWrap.addView(bottomBar,new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,dp(60)));

  for(int i=0;i<5;i++){
   final int index=i;
   LinearLayout item=new LinearLayout(this);
   item.setOrientation(LinearLayout.VERTICAL);
   item.setGravity(Gravity.CENTER);
   item.setClickable(true);
   item.setFocusable(true);
   item.setContentDescription(i<TAB_COUNT?TAB_LABELS[i]:"更多");
   item.setPadding(dp(2),dp(4),dp(2),dp(4));

   ImageView icon=new ImageView(this);
   icon.setImageResource(i<TAB_COUNT?TAB_ICONS[i]:R.drawable.ic_nav_more);
   icon.setScaleType(ImageView.ScaleType.FIT_CENTER);
   LinearLayout.LayoutParams iconLp=new LinearLayout.LayoutParams(dp(22),dp(22));
   iconLp.bottomMargin=dp(2);
   item.addView(icon,iconLp);

   TextView label=new TextView(this);
   label.setText(i<TAB_COUNT?TAB_LABELS[i]:"更多");
   label.setTextSize(TypedValue.COMPLEX_UNIT_SP,11);
   label.setSingleLine(true);
   label.setGravity(Gravity.CENTER);
   item.addView(label,new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,ViewGroup.LayoutParams.WRAP_CONTENT));

   item.setOnClickListener(v->{
    if(index<TAB_COUNT)selectTab(index);
    else showMoreMenu();
   });

   LinearLayout.LayoutParams itemLp=new LinearLayout.LayoutParams(0,ViewGroup.LayoutParams.MATCH_PARENT,1f);
   bottomBar.addView(item,itemLp);
   navItems[i]=item;
   navIcons[i]=icon;
   navTexts[i]=label;
  }

  rootLayout.addView(bottomBarWrap);
 }

 private void applyBottomBarTheme(boolean dark){
  if(bottomBarWrap==null||bottomBar==null||bottomDivider==null)return;
  int bg=dark?Color.rgb(28,28,30):Color.rgb(251,251,253);
  int div=dark?Color.argb(26,255,255,255):Color.argb(20,0,0,0);
  int inactive=dark?Color.rgb(161,161,166):Color.rgb(110,110,115);
  int active=dark?Color.rgb(41,151,255):Color.rgb(0,113,227);
  int pill=dark?Color.argb(34,41,151,255):Color.argb(18,0,113,227);
  int ripple=dark?Color.argb(36,255,255,255):Color.argb(24,0,113,227);

  bottomBarWrap.setBackgroundColor(bg);
  bottomDivider.setBackgroundColor(div);
  rootLayout.setBackgroundColor(dark?Color.rgb(29,29,31):Color.rgb(251,251,253));

  for(int i=0;i<5;i++){
   if(navItems[i]==null||navIcons[i]==null||navTexts[i]==null)continue;
   boolean selected=(i==activeTab);
   navIcons[i].setColorFilter(selected?active:inactive);
   navTexts[i].setTextColor(selected?active:inactive);
   navTexts[i].setTypeface(Typeface.DEFAULT,selected?Typeface.BOLD:Typeface.NORMAL);
   GradientDrawable shape=new GradientDrawable();
   shape.setCornerRadius(dp(12));
   shape.setColor(selected?pill:Color.TRANSPARENT);
   GradientDrawable mask=new GradientDrawable();
   mask.setCornerRadius(dp(12));
   mask.setColor(Color.WHITE);
   navItems[i].setBackground(new RippleDrawable(ColorStateList.valueOf(ripple),shape,mask));
  }
 }

 private void updateBottomBarVisibility(){
  if(bottomBarWrap==null)return;
  WebView current=activeWebView();
  String url=current!=null?current.getUrl():null;
  boolean onLogin=false;
  if(url!=null&&!url.isEmpty()){
   try{onLogin=isLoginPath(Uri.parse(url).getPath());}catch(Throwable ignored){}
  }
  boolean hide=keyboardVisible||(activeTab>=0&&activeTab<TAB_COUNT&&tabHideChrome[activeTab])||onLogin;
  int nextVis=hide?View.GONE:View.VISIBLE;
  if(bottomBarWrap.getVisibility()!=nextVis){
   bottomBarWrap.setVisibility(nextVis);
   String bg=(activeTab>=0&&activeTab<TAB_COUNT)?tabBg[activeTab]:null;
   boolean dark=(activeTab>=0&&activeTab<TAB_COUNT&&tabThemeKnown[activeTab])?tabDark[activeTab]:currentDark;
   applySystemBars(dark,bg);
  }
 }

 private void attachKeyboardWatcher(){
  try{
   keyboardLayoutListener=()->{
    try{
     Rect r=new Rect();
     rootLayout.getWindowVisibleDisplayFrame(r);
     int rootHeight=rootLayout.getRootView().getHeight();
     if(rootHeight<=0)return;
     boolean kb=(rootHeight-r.bottom)>dp(140);
     if(kb!=keyboardVisible){
      keyboardVisible=kb;
      updateBottomBarVisibility();
     }
    }catch(Throwable ignored){}
   };
   rootLayout.getViewTreeObserver().addOnGlobalLayoutListener(keyboardLayoutListener);
  }catch(Throwable ignored){}
 }

 @SuppressLint("SetJavaScriptEnabled")
 private WebView createTabWebView(final int tabIndex){
  WebView wv=new WebView(this);
  boolean initDark=(tabThemeKnown[tabIndex]?tabDark[tabIndex]:currentDark);
  wv.setBackgroundColor(initDark?Color.rgb(29,29,31):Color.rgb(251,251,253));
  FrameLayout.LayoutParams lp=new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.MATCH_PARENT);
  wv.setLayoutParams(lp);
  wv.setVisibility(tabIndex==activeTab?View.VISIBLE:View.INVISIBLE);

  WebSettings settings=wv.getSettings();
  settings.setJavaScriptEnabled(true);
  settings.setDomStorageEnabled(true);
  settings.setAllowFileAccess(false);
  settings.setAllowContentAccess(true);
  settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
  settings.setMediaPlaybackRequiresUserGesture(false);
  settings.setUseWideViewPort(true);
  settings.setLoadWithOverviewMode(true);
  settings.setSupportZoom(true);
  settings.setBuiltInZoomControls(true);
  settings.setDisplayZoomControls(false);
  String ua=settings.getUserAgentString();
  if(ua!=null&&!ua.contains("LanmaoAndroidApp/")){
   settings.setUserAgentString(ua+APP_UA_TOKEN);
  }

  if(bridgeReady){
   WebViewCompat.addWebMessageListener(wv,"LanmaoFiles",Collections.singleton(ORIGIN),(view,message,origin,mainFrame,proxy)->{
    if(!mainFrame||!trusted(origin)||!trusted(Uri.parse(view.getUrl()==null?"":view.getUrl())))return;
    receive(tabIndex,message.getData(),proxy);
   });
   try{
    WebViewCompat.addWebMessageListener(wv,"LanmaoNative",Collections.singleton(ORIGIN),(view,message,origin,mainFrame,proxy)->{
     if(!mainFrame||!trusted(origin)||!trusted(Uri.parse(view.getUrl()==null?"":view.getUrl())))return;
     receiveNativeMessage(tabIndex,message.getData());
    });
   }catch(Throwable ignored){}
  }

  wv.setWebViewClient(new WebViewClient(){
   @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request){
    try{
     WebResourceResponse res=assetResolver.shouldInterceptRequest(request);
     if(res!=null)return res;
    }catch(Throwable ignored){}
    return super.shouldInterceptRequest(view,request);
   }
   @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){
    return navigate(tabIndex,request.getUrl());
   }
   @Override @SuppressWarnings("deprecation") public boolean shouldOverrideUrlLoading(WebView view,String url){
    return navigate(tabIndex,Uri.parse(url));
   }
   @Override public void onPageStarted(WebView view,String url,Bitmap icon){
    if(saveId!=null&&saveTab==tabIndex){
     abortSave("页面已切换，保存已停止；请检查是否留下未完整文件。");
    }
    tabHideChrome[tabIndex]=false;
    tabAmbientPlaying[tabIndex]=false;
    tabAmbientLabel[tabIndex]="";
    if(focusOwnerTab==tabIndex){
     focusRunning=false;
     focusEndTime=0L;
     FocusAlarmReceiver.cancel(MainActivity.this);
    }
    syncForegroundService();
    if(tabIndex==activeTab)updateBottomBarVisibility();
   }
   @Override public void onPageFinished(WebView view,String url){
    if(tabIndex==activeTab&&progressBar!=null)progressBar.setVisibility(View.GONE);
    Uri parsed=Uri.parse(url==null?"":url);
    String path=parsed.getPath();
    if(trusted(parsed)){
     if(tabSignedIn[tabIndex]&&isLoginPath(path)){
      handleSignedOutFromTab(tabIndex);
     }else if(routeToTab(path)!=-1&&!isOfflinePath(path)){
      tabSignedIn[tabIndex]=true;
     }
    }
    if(bridgeReady&&trusted(parsed)){
     injectAssetScript(view,"download.js","导出组件加载失败，请重新打开应用。");
     injectAssetScript(view,"native-bridge.js",null);
     notifyTabVisibility(view,foreground&&tabIndex==activeTab);
     String scrollId=pendingScrollId[tabIndex];
     if(scrollId!=null&&!scrollId.isEmpty()){
      pendingScrollId[tabIndex]=null;
      view.evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.scrollToTarget("+JSONObject.quote(scrollId)+")",null);
     }
     if(tabIndex==TAB_HOME&&pendingSpotlight){
      pendingSpotlight=false;
      view.evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.openSpotlight()",null);
     }
    }
    if(tabIndex==activeTab)updateBottomBarVisibility();
   }
  });

  wv.setWebChromeClient(new WebChromeClient(){
   @Override public void onProgressChanged(WebView view,int newProgress){
    if(tabIndex!=activeTab||progressBar==null)return;
    if(newProgress>=100){
     progressBar.setVisibility(View.GONE);
    }else{
     progressBar.setVisibility(View.VISIBLE);
     progressBar.setProgress(Math.max(8,newProgress));
    }
   }
   @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params){
    if(!trusted(Uri.parse(view.getUrl()==null?"":view.getUrl()))){callback.onReceiveValue(null);return true;}
    if(fileCallback!=null)fileCallback.onReceiveValue(null);
    fileCallback=callback;
    // Build a real document-picker intent: WebView accept lists can contain
    // comma-separated extensions which some Android pickers reject as a MIME type.
    Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT);
    intent.addCategory(Intent.CATEGORY_OPENABLE);
    intent.setType("*/*");
    ArrayList<String> types=new ArrayList<>();
    String[] accepts=params.getAcceptTypes();
    if(accepts!=null)for(String group:accepts){
     if(group==null)continue;
     for(String raw:group.split(",")){
      String type=raw.trim().toLowerCase(Locale.ROOT);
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

  wv.setDownloadListener((url,agent,disposition,mime,length)->{
   if(url.startsWith("blob:")){
    if(bridgeReady&&trusted(Uri.parse(wv.getUrl()==null?"":wv.getUrl()))&&url.startsWith("blob:https://lanmaospace-app.pages.dev/"))
     wv.evaluateJavascript("window.LanmaoExport&&window.LanmaoExport.start("+JSONObject.quote(url)+")",null);
    else note("当前系统 WebView 不支持文件导出，请更新 WebView 或使用系统浏览器。");
   }else external(Uri.parse(url));
  });

  tabViews[tabIndex]=wv;
  webContainer.addView(wv,0);
  if(progressBar!=null)progressBar.bringToFront();
  return wv;
 }

 private void selectTab(int targetTab){
  selectTab(targetTab,null);
 }

 private void selectTab(int targetTab,String overrideInitialUrl){
  if(targetTab<0||targetTab>=TAB_COUNT)return;
  if(targetTab==activeTab&&tabViews[targetTab]!=null){
   WebView current=tabViews[targetTab];
   String curUrl=current.getUrl();
   String curPath=curUrl!=null?normalizePath(Uri.parse(curUrl).getPath()):"";
   String rootPath=normalizePath(Uri.parse(TAB_URLS[targetTab]).getPath());
   if(!rootPath.equals(curPath)){
    current.loadUrl(TAB_URLS[targetTab]);
   }else{
    current.evaluateJavascript("window.scrollTo({top:0,behavior:'smooth'})",null);
   }
   return;
  }

  WebView prev=activeWebView();
  if(prev!=null){
   // Keep inactive tabs invisible instead of calling onPause() so ambient playback & timers stay alive.
   notifyTabVisibility(prev,false);
   if(activeTab==TAB_READER)trimReaderMemory();
   prev.setVisibility(View.INVISIBLE);
   prev.clearFocus();
  }

  activeTab=targetTab;
  boolean created=(tabViews[targetTab]==null);
  WebView next=created?createTabWebView(targetTab):tabViews[targetTab];
  if(created){
   next.loadUrl(overrideInitialUrl!=null?overrideInitialUrl:TAB_URLS[targetTab]);
  }else{
   String curUrl=next.getUrl();
   if(curUrl!=null&&isLoginPath(Uri.parse(curUrl).getPath())&&hasAnySignedInTab()){
    next.loadUrl(overrideInitialUrl!=null?overrideInitialUrl:TAB_URLS[targetTab]);
   }
  }

  next.setVisibility(View.VISIBLE);
  next.bringToFront();
  next.requestFocus();
  if(progressBar!=null){
   progressBar.bringToFront();
   if(next.getProgress()>=100)progressBar.setVisibility(View.GONE);
  }

  boolean dark=tabThemeKnown[targetTab]?tabDark[targetTab]:currentDark;
  String bg=tabBg[targetTab];
  applyBottomBarTheme(dark);
  updateBottomBarVisibility();
  applySystemBars(dark,bg);
  next.evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.syncTheme()",null);
  notifyTabVisibility(next,foreground);
 }

 private void openInTab(int targetTab,String fullUrl,String fragment,String query){
  boolean hasQuery=(query!=null&&!query.isEmpty());
  boolean existed=(tabViews[targetTab]!=null);
  String targetNorm=normalizePath(Uri.parse(fullUrl).getPath());
  String currentNorm=existed&&tabViews[targetTab].getUrl()!=null
   ?normalizePath(Uri.parse(tabViews[targetTab].getUrl()).getPath())
   :"";

  if(!existed){
   pendingScrollId[targetTab]=fragment;
   selectTab(targetTab,fullUrl);
   return;
  }

  if(activeTab!=targetTab)selectTab(targetTab);
  WebView targetView=tabViews[targetTab];
  if(targetView==null)return;
  if(hasQuery||!targetNorm.equals(currentNorm)){
   pendingScrollId[targetTab]=fragment;
   targetView.loadUrl(fullUrl);
  }else if(fragment!=null&&!fragment.isEmpty()){
   pendingScrollId[targetTab]=null;
   targetView.evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.openSection("+JSONObject.quote(fragment)+")",value->{
    if(!"true".equals(value)&&targetView==activeWebView()){
     pendingScrollId[targetTab]=fragment;
     targetView.loadUrl(fullUrl);
    }
   });
  }
 }

 private void handleSignedOutFromTab(int signedOutTab){
  for(int i=0;i<TAB_COUNT;i++)tabSignedIn[i]=false;
  for(int i=0;i<TAB_COUNT;i++){
   if(i!=signedOutTab&&tabViews[i]!=null){
    WebView stale=tabViews[i];
    tabViews[i]=null;
    tabThemeKnown[i]=false;
    tabBg[i]=null;
    tabHideChrome[i]=false;
    tabAmbientPlaying[i]=false;
    tabAmbientLabel[i]="";
    try{webContainer.removeView(stale);}catch(Throwable ignored){}
    try{stale.destroy();}catch(Throwable ignored){}
   }
  }
  focusRunning=false;
  focusEndTime=0L;
  focusOwnerTab=-1;
  lastAmbientTab=-1;
  FocusAlarmReceiver.cancel(this);
  syncForegroundService();
 }

 private void showMoreMenu(){
  try{
   if(moreDialog!=null&&moreDialog.isShowing())moreDialog.dismiss();
   boolean dark=currentDark;
   int sheetBg=dark?Color.rgb(28,28,30):Color.rgb(251,251,253);
   int titleColor=dark?Color.rgb(245,245,247):Color.rgb(29,29,31);
   int mutedColor=dark?Color.rgb(161,161,166):Color.rgb(110,110,115);
   int accentColor=dark?Color.rgb(41,151,255):Color.rgb(0,113,227);
   int dangerColor=dark?Color.rgb(255,69,58):Color.rgb(255,59,48);
   int dividerColor=dark?Color.argb(26,255,255,255):Color.argb(18,0,0,0);
   int rippleColor=dark?Color.argb(28,255,255,255):Color.argb(18,0,0,0);

   Dialog dialog=new Dialog(this);
   dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);

   LinearLayout container=new LinearLayout(this);
   container.setOrientation(LinearLayout.VERTICAL);
   container.setPadding(dp(20),dp(16),dp(20),dp(20));
   GradientDrawable bg=new GradientDrawable();
   bg.setColor(sheetBg);
   float r=dp(22);
   bg.setCornerRadii(new float[]{r,r,r,r,0f,0f,0f,0f});
   container.setBackground(bg);

   LinearLayout header=new LinearLayout(this);
   header.setOrientation(LinearLayout.HORIZONTAL);
   header.setGravity(Gravity.CENTER_VERTICAL);
   header.setPadding(0,0,0,dp(8));

   TextView heading=new TextView(this);
   heading.setText("常用功能");
   heading.setTextSize(TypedValue.COMPLEX_UNIT_SP,20);
   heading.setTypeface(Typeface.DEFAULT_BOLD);
   heading.setTextColor(titleColor);
   header.addView(heading,new LinearLayout.LayoutParams(0,ViewGroup.LayoutParams.WRAP_CONTENT,1f));

   TextView closeBtn=new TextView(this);
   closeBtn.setText("关闭");
   closeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP,15);
   closeBtn.setTextColor(accentColor);
   closeBtn.setPadding(dp(12),dp(8),dp(4),dp(8));
   closeBtn.setOnClickListener(v->dialog.dismiss());
   header.addView(closeBtn);
   container.addView(header);

   ScrollView scroll=new ScrollView(this);
   LinearLayout list=new LinearLayout(this);
   list.setOrientation(LinearLayout.VERTICAL);

   addMoreRow(list,"自然声音","溪流、雨声与柔和伴读",titleColor,mutedColor,dividerColor,rippleColor,true,()->{
    dialog.dismiss();
    openInTab(TAB_STUDY,TAB_URLS[TAB_STUDY]+"#ambient","ambient",null);
   });
   addMoreRow(list,"留言板","交流与反馈",titleColor,mutedColor,dividerColor,rippleColor,true,()->{
    dialog.dismiss();
    openInTab(TAB_HOME,TAB_URLS[TAB_HOME]+"#contact","contact",null);
   });
   addMoreRow(list,"搜索本站","快速查找功能与内容",titleColor,mutedColor,dividerColor,rippleColor,true,()->{
    dialog.dismiss();
    if(tabViews[TAB_HOME]==null){
     pendingSpotlight=true;
     selectTab(TAB_HOME);
    }else{
     selectTab(TAB_HOME);
     tabViews[TAB_HOME].evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.openSpotlight()",null);
    }
   });
   addMoreRow(list,"账号安全","改密与全设备退出",titleColor,mutedColor,dividerColor,rippleColor,true,()->{
    dialog.dismiss();
    openInTab(TAB_SPACE,"https://lanmaospace-app.pages.dev/account",null,null);
   });
   addMoreRow(list,"设置头像","预设与图片上传",titleColor,mutedColor,dividerColor,rippleColor,true,()->{
    dialog.dismiss();
    openInTab(TAB_SPACE,"https://lanmaospace-app.pages.dev/profile",null,null);
   });
   addMoreRow(list,"店主备忘录","需要店主身份和独立口令",titleColor,mutedColor,dividerColor,rippleColor,true,()->{
    dialog.dismiss();
    openInTab(TAB_SPACE,"https://lanmaospace-app.pages.dev/memo",null,null);
   });

   addMoreRow(list,dark?"切换为浅色外观":"切换为深色外观",null,titleColor,mutedColor,dividerColor,rippleColor,true,()->{
    dialog.dismiss();
    String nextChoice=dark?"light":"dark";
    for(int i=0;i<TAB_COUNT;i++){
     if(tabViews[i]!=null){
      tabViews[i].evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.applySiteTheme("+JSONObject.quote(nextChoice)+")",null);
     }
    }
    applySystemBars(!dark,null);
   });
   addMoreRow(list,"刷新当前页",null,titleColor,mutedColor,dividerColor,rippleColor,true,()->{
    dialog.dismiss();
    WebView current=activeWebView();
    if(current!=null)current.reload();
   });
   addMoreRow(list,"检查版本更新","当前版本 v"+getAppVersionName()+" · 点击检测并下载最新安装包",titleColor,mutedColor,dividerColor,rippleColor,true,()->{
    dialog.dismiss();
    AppUpdateChecker.checkForUpdates(this,true);
   });
   addMoreRow(list,"退出当前登录",null,dangerColor,mutedColor,dividerColor,rippleColor,false,()->{
    dialog.dismiss();
    WebView current=activeWebView();
    if(current!=null){
     current.evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.triggerSignOut()",null);
    }
   });

   scroll.addView(list);
   LinearLayout.LayoutParams scrollLp=new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.WRAP_CONTENT);
   container.addView(scroll,scrollLp);

   dialog.setContentView(container);
   Window w=dialog.getWindow();
   if(w!=null){
    w.setBackgroundDrawableResource(android.R.color.transparent);
    WindowManager.LayoutParams lp=w.getAttributes();
    lp.width=WindowManager.LayoutParams.MATCH_PARENT;
    lp.height=WindowManager.LayoutParams.WRAP_CONTENT;
    lp.gravity=Gravity.BOTTOM;
    w.setAttributes(lp);
   }
   moreDialog=dialog;
   dialog.show();
  }catch(Throwable ignored){}
 }

 private void addMoreRow(LinearLayout parent,String title,String subtitle,int titleColor,int mutedColor,int dividerColor,int rippleColor,boolean withDivider,Runnable action){
  LinearLayout row=new LinearLayout(this);
  row.setOrientation(LinearLayout.VERTICAL);
  row.setPadding(dp(4),dp(13),dp(4),dp(13));
  row.setClickable(true);
  row.setFocusable(true);
  GradientDrawable mask=new GradientDrawable();
  mask.setColor(Color.WHITE);
  row.setBackground(new RippleDrawable(ColorStateList.valueOf(rippleColor),null,mask));

  TextView t=new TextView(this);
  t.setText(title);
  t.setTextSize(TypedValue.COMPLEX_UNIT_SP,16);
  t.setTypeface(Typeface.DEFAULT_BOLD);
  t.setTextColor(titleColor);
  row.addView(t);

  if(subtitle!=null&&!subtitle.isEmpty()){
   TextView s=new TextView(this);
   s.setText(subtitle);
   s.setTextSize(TypedValue.COMPLEX_UNIT_SP,13);
   s.setTextColor(mutedColor);
   s.setPadding(0,dp(2),0,0);
   row.addView(s);
  }

  row.setOnClickListener(v->action.run());
  parent.addView(row,new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.WRAP_CONTENT));

  if(withDivider){
   View div=new View(this);
   div.setBackgroundColor(dividerColor);
   parent.addView(div,new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,1));
  }
 }

 // The process-wide controller must not retain a destroyed activity and its WebViews.
 private static ServiceWorkerClientCompat bundledWorkerClient(final OfflineAssetResolver resolver){
  return new ServiceWorkerClientCompat(){
   @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest request){
    return resolver.shouldInterceptRequest(request);
   }
  };
 }

 @Override protected void onCreate(Bundle state){
  super.onCreate(state);
  installCrashRecorder();
  assetResolver=new OfflineAssetResolver(this);
  buildShellUi();
  // 保留系统状态栏与手势区，先挂载根视图再设置系统栏，避免 Android 11-14 OEM 空指针闪退。
  setContentView(rootLayout);
  applySystemBars(isSystemNight(),null);
  attachKeyboardWatcher();

  try{
   if(WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)
      &&WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)){
    ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(bundledWorkerClient(assetResolver));
   }
  }catch(Throwable ignored){}
  bridgeReady=WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
  registerPauseReceiver();
  selectTab(TAB_HOME);
  showLastCrashIfAny();
  // The first onResume also covers cold start.
 }

 private void injectAssetScript(WebView view,String assetName,String errorNotice){
  try{
   String script=bridgeScripts.get(assetName);
   if(script==null){
    try(InputStream in=getAssets().open(assetName);ByteArrayOutputStream bytes=new ByteArrayOutputStream()){
     byte[] b=new byte[4096];int n;while((n=in.read(b))!=-1)bytes.write(b,0,n);
     script=bytes.toString("UTF-8");
     bridgeScripts.put(assetName,script);
    }
   }
   view.evaluateJavascript(script,null);
  }catch(Exception e){
   if(errorNotice!=null)note(errorNotice);
  }
 }

 private void registerPauseReceiver(){
  try{
   pauseReceiver=new BroadcastReceiver(){
    @Override public void onReceive(Context context,Intent intent){
     long expected=intent.getLongExtra(LanmaoForegroundService.EXTRA_FOCUS_END_TIME,-1L);
     if(expected<0||(expected>0&&(!focusRunning||expected!=focusEndTime)))return;
     if(expected==0&&focusRunning&&focusEndTime>System.currentTimeMillis())return;
     for(int i=0;i<TAB_COUNT;i++){
      tabAmbientPlaying[i]=false;
      tabAmbientLabel[i]="";
     }
     ambientPlaying=false;
     ambientLabel="";
     focusRunning=false;
     focusEndTime=0L;
     int focusTarget=(focusOwnerTab>=0&&focusOwnerTab<TAB_COUNT&&tabViews[focusOwnerTab]!=null)?focusOwnerTab:activeTab;
     for(int i=0;i<TAB_COUNT;i++){
      if(tabViews[i]==null)continue;
      if(expected>0&&i==focusTarget){
       tabViews[i].evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.pauseFromNotification("+expected+")",null);
      }else{
       tabViews[i].evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.pauseAmbientFromNotification()",null);
      }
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

 private void recomputeAmbientState(){
  boolean any=false;
  String label="";
  if(lastAmbientTab>=0&&lastAmbientTab<TAB_COUNT&&tabAmbientPlaying[lastAmbientTab]){
   any=true;
   label=tabAmbientLabel[lastAmbientTab];
  }else{
   for(int i=0;i<TAB_COUNT;i++){
    if(tabAmbientPlaying[i]){
     any=true;
     label=tabAmbientLabel[i];
     break;
    }
   }
  }
  ambientPlaying=any;
  ambientLabel=label==null?"":label;
 }

 private void receiveNativeMessage(int tabIndex,String raw){
  if(raw==null||raw.length()>10000||tabIndex<0||tabIndex>=TAB_COUNT)return;
  try{
   JSONObject m=new JSONObject(raw);
   String type=m.optString("type","");
   if("theme".equals(type)){
    boolean dark=m.optBoolean("dark",isSystemNight());
    String bg=m.optString("bg","");
    runOnUiThread(()->{
     tabDark[tabIndex]=dark;
     tabBg[tabIndex]=bg;
     tabThemeKnown[tabIndex]=true;
     if(tabIndex==activeTab)applySystemBars(dark,bg);
    });
   }else if("chrome".equals(type)){
    boolean hideTabBar=m.optBoolean("hideTabBar",false);
    runOnUiThread(()->{
     tabHideChrome[tabIndex]=hideTabBar;
     if(tabIndex==activeTab)updateBottomBarVisibility();
    });
   }else if("focus".equals(type)){
    boolean running=m.optBoolean("running",false);
    String mode=m.optString("mode","focus");
    long endTime=m.optLong("endTime",0L);
    boolean sound=m.optBoolean("sound",true);
    String label=m.optString("label","");
    runOnUiThread(()->{
     if(!running&&focusOwnerTab!=-1&&focusOwnerTab!=tabIndex&&focusRunning){
      return;
     }
     if(running)focusOwnerTab=tabIndex;
     else if(focusOwnerTab==tabIndex)focusOwnerTab=-1;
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
     tabAmbientPlaying[tabIndex]=playing;
     tabAmbientLabel[tabIndex]=label;
     if(playing)lastAmbientTab=tabIndex;
     recomputeAmbientState();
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
   for(int i=0;i<TAB_COUNT;i++){
    if(tabViews[i]!=null)tabViews[i].onResume();
   }
   WebView current=activeWebView();
   if(current!=null){
    current.evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.syncTheme()",null);
    notifyTabVisibility(current,true);
   }
  }catch(Throwable ignored){}
  AppUpdateChecker.checkForUpdates(this,false);
 }

 private void notifyTabVisibility(WebView view,boolean active){
  if(view==null)return;
  try{
   String url=view.getUrl();
   if(url!=null&&trusted(Uri.parse(url))){
    view.evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.setTabVisible("+(active?"true":"false")+")",null);
   }
  }catch(Throwable ignored){}
 }

 private boolean isTabBusyInBackground(int tabIndex){
  if(tabIndex<0||tabIndex>=TAB_COUNT)return false;
  if(tabAmbientPlaying[tabIndex])return true;
  if(focusRunning&&focusOwnerTab==tabIndex)return true;
  if((saveId!=null||savePickerOpen)&&saveTab==tabIndex)return true;
  if(fileCallback!=null&&tabIndex==activeTab)return true;
  return false;
 }

 private void trimReaderMemory(){
  WebView reader=tabViews[TAB_READER];
  if(reader==null)return;
  try{
   String url=reader.getUrl();
   if(url!=null&&trusted(Uri.parse(url))){
    reader.evaluateJavascript("window.dispatchEvent(new Event('lanmao-trim-memory'))",null);
   }
  }catch(RuntimeException ignored){}
 }

 @Override public void onTrimMemory(int level){
  super.onTrimMemory(level);
  if(level>=TRIM_MEMORY_RUNNING_LOW)trimReaderMemory();
 }

 @Override protected void onPause(){
  foreground=false;
  super.onPause();
 }

 @Override protected void onStop(){
  super.onStop();
  try{
   notifyTabVisibility(activeWebView(),false);
   for(int i=0;i<TAB_COUNT;i++){
    if(tabViews[i]!=null&&!isTabBusyInBackground(i)){
     tabViews[i].onPause();
    }
   }
  }catch(Throwable ignored){}
 }

 @Override public void onConfigurationChanged(Configuration newConfig){
  super.onConfigurationChanged(newConfig);
  try{
   boolean hasAny=false;
   for(int i=0;i<TAB_COUNT;i++){
    if(tabViews[i]!=null){
     hasAny=true;
     tabViews[i].evaluateJavascript("window.LanmaoNativeBridge&&window.LanmaoNativeBridge.syncTheme()",null);
    }
   }
   if(!hasAny){
    applySystemBars(isSystemNight(),null);
   }
  }catch(Throwable ignored){}
 }

 private void respond(String type){
  respond(reply,saveId,type);
 }
 private void respond(JavaScriptReplyProxy proxy,String id,String type){
  if(proxy==null||id==null)return;
  try{JSONObject m=new JSONObject();m.put("type",type);m.put("id",id);proxy.postMessage(m.toString());}catch(Exception ignored){}
 }

 private void receive(int tabIndex,String raw,JavaScriptReplyProxy proxy){
  if(raw==null||raw.length()>100000)return;
  try{
   JSONObject m=new JSONObject(raw);String type=m.getString("type"),id=m.getString("id");
   if("begin".equals(type)){
    if(saveId!=null||savePickerOpen){respond(proxy,id,"busy");return;}
    long size=m.getLong("size");if(size<0||size>64L*1024*1024){respond(proxy,id,"error");return;}
    saveId=id;saveTab=tabIndex;expected=size;received=0;reply=proxy;
    String name=m.optString("name","lanmao-export.bin").replaceAll("[\\\\/\\p{Cntrl}]","_");
    if(name.length()>160)name=name.substring(0,160);
    Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT);intent.addCategory(Intent.CATEGORY_OPENABLE);
    intent.setType("application/json".equals(m.optString("mime"))?"application/json":"application/octet-stream");
    intent.putExtra(Intent.EXTRA_TITLE,name);
    startActivityForResult(intent,SAVE_FILE);savePickerOpen=true;return;
   }
   if(tabIndex!=saveTab||!id.equals(saveId))return;
   if("chunk".equals(type)){
    if(output==null||m.getLong("offset")!=received)throw new Exception();
    byte[] bytes=Base64.decode(m.getString("data"),Base64.NO_WRAP);
    if(bytes.length>65536||received+bytes.length>expected)throw new Exception();
    output.write(bytes);received+=bytes.length;respond("ack");
   }else if("end".equals(type)){
    if(output==null||received!=expected)throw new Exception();
    output.close();output=null;respond("done");clearSave();note("文件已保存到所选位置。");
   }else if("abort".equals(type))abortSave("保存已停止，请检查是否留下未完整文件。");
  }catch(Exception e){if(tabIndex==saveTab)abortSave("保存失败，请检查是否留下未完整文件，并重新导出。");}
 }

 private void clearSave(){saveId=null;saveTab=-1;reply=null;expected=0;received=0;}
 private void abortSave(String message){try{if(output!=null)output.close();}catch(Exception ignored){}output=null;respond("error");clearSave();note(message);}

 @Override protected void onActivityResult(int request,int result,Intent data){
  super.onActivityResult(request,result,data);
  if(request==PICK_FILE&&fileCallback!=null){
   Uri[] values=WebChromeClient.FileChooserParams.parseResult(result,data);
   ArrayList<Uri> safe=new ArrayList<>();if(values!=null)for(Uri u:values)if("content".equals(u.getScheme()))safe.add(u);
   fileCallback.onReceiveValue(safe.isEmpty()?null:safe.toArray(new Uri[0]));fileCallback=null;
  }else if(request==SAVE_FILE){
   savePickerOpen=false;
   if(saveId==null)return;
   if(result!=RESULT_OK||data==null||data.getData()==null){respond("cancel");clearSave();return;}
   try{output=getContentResolver().openOutputStream(data.getData());if(output==null)throw new Exception();respond("ready");}
   catch(Exception e){abortSave("无法写入所选位置，请重新选择。");}
  }
 }

 @Override @SuppressWarnings("deprecation") public void onBackPressed(){
  if(moreDialog!=null&&moreDialog.isShowing()){
   moreDialog.dismiss();
   return;
  }
  final WebView current=activeWebView();
  if(current==null){
   finish();
   return;
  }
  // 优先由网页处理。旧页面也通过按钮和遮罩触发阅读器完整的关闭逻辑。
  current.evaluateJavascript("(function(){"+
   "if(window.__lanmaoHandleBack)return window.__lanmaoHandleBack();"+
   "var d=document.querySelector('dialog[open]');if(d&&d.close){d.close();return true;}"+
   "var button=document.querySelector('body.focus-zen-active #focus-zen-close, #pomodoro-panel:not([hidden]) #pomodoro-close');"+
   "if(!button&&document.querySelector('.reader-drawer:not([hidden])'))button=document.getElementById('reader-backdrop');"+
   "if(!button)button=document.querySelector('#view-reader:not([hidden]) #btn-back-to-shelf');"+
   "if(!button)return false;button.click();return true;})()",value->{
   if(current!=activeWebView())return;
   if(!"true".equals(value)){
    if(current.canGoBack())current.goBack();
    else if(activeTab!=TAB_HOME)selectTab(TAB_HOME);
    else finish();
   }
  });
 }

 @Override public boolean dispatchKeyEvent(KeyEvent event){
  if(event.getAction()==KeyEvent.ACTION_DOWN){
   int code=event.getKeyCode();
   if(code==KeyEvent.KEYCODE_VOLUME_DOWN||code==KeyEvent.KEYCODE_VOLUME_UP){
    WebView current=activeWebView();
    if(current!=null){
     String keyName=(code==KeyEvent.KEYCODE_VOLUME_DOWN)?"VolumeDown":"VolumeUp";
     current.evaluateJavascript("(function(){if(window.__lanmaoVolumeKey){return window.__lanmaoVolumeKey('"+keyName+"');}return false;})()",value->{});
    }
   }
  }
  return super.dispatchKeyEvent(event);
 }

 @Override protected void onDestroy(){
  foreground=false;
  AppUpdateChecker.dismissDialog();
  if(moreDialog!=null&&moreDialog.isShowing()){
   try{moreDialog.dismiss();}catch(Throwable ignored){}
  }
  moreDialog=null;
  if(rootLayout!=null&&keyboardLayoutListener!=null){
   try{rootLayout.getViewTreeObserver().removeOnGlobalLayoutListener(keyboardLayoutListener);}catch(Throwable ignored){}
   keyboardLayoutListener=null;
  }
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
  for(int i=0;i<TAB_COUNT;i++){
   if(tabViews[i]!=null){
    try{if(webContainer!=null)webContainer.removeView(tabViews[i]);}catch(Throwable ignored){}
    try{tabViews[i].destroy();}catch(Throwable ignored){}
    tabViews[i]=null;
   }
  }
  super.onDestroy();
 }
}

// Win7 SP1, Unicode. Only fixed application identifiers are accepted.
// No protocol command templates, window titles, keystrokes or model-provided arguments.
#define WINVER 0x0601
#define _WIN32_WINNT 0x0601
#ifndef UNICODE
#define UNICODE
#endif
#define _UNICODE
#include <windows.h>
#include <shlwapi.h>
#include <string>
#include <set>
#include <vector>
#include <cstdio>

using std::wstring;
static bool equal(const wstring &a,const wstring &b){return !_wcsicmp(a.c_str(),b.c_str());}
static bool exists(const wstring &p) {
  DWORD a=GetFileAttributesW(p.c_str());
  return a!=INVALID_FILE_ATTRIBUTES && !(a&FILE_ATTRIBUTE_DIRECTORY);
}
static wstring nameOf(const wstring &p) { return PathFindFileNameW(p.c_str()); }
static wstring value(HKEY hive, const wstring &path, const wchar_t* field=NULL) {
  wchar_t v[1024]={}; DWORD size=sizeof(v),type=0;
  if (RegGetValueW(hive,path.c_str(),field,RRF_RT_REG_SZ|RRF_RT_REG_EXPAND_SZ,&type,v,&size)!=ERROR_SUCCESS) return L"";
  return v;
}
static wstring registered(const wstring &name) {
  wstring key=L"Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\"+name;
  for(auto hive:{HKEY_CURRENT_USER,HKEY_LOCAL_MACHINE}){
    auto p=value(hive,key);
    if(p.size()>2 && p.front()==L'"' && p.back()==L'"') p=p.substr(1,p.size()-2);
    if(exists(p) && equal(nameOf(p),name)) return p;
  }
  return L"";
}
static wstring webBrowser(const wstring &app){
  if(app==L"edge") return registered(L"msedge.exe");
  if(app==L"chrome") return registered(L"chrome.exe");
  if(app==L"firefox") return registered(L"firefox.exe");
  auto prog=value(HKEY_CURRENT_USER,L"Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice",L"ProgId");
  for(const auto& key:{prog,wstring(L"https"),wstring(L".html")}) {
    if(key.empty()) continue;
    wchar_t buf[1024]={}; DWORD len=1024;
    if(S_OK==AssocQueryStringW(ASSOCF_NONE,ASSOCSTR_EXECUTABLE,key.c_str(),L"open",buf,&len) && exists(buf)) return buf;
    if(key==prog && !prog.empty()) {
      if(equal(key,L"MSEdgeHTM")) return registered(L"msedge.exe");
      if(key.find(L"ChromeHTML")==0) return registered(L"chrome.exe");
      if(key.find(L"FirefoxURL")==0) return registered(L"firefox.exe");
      return L"";
    }
  }
  return L"";
}
struct WindowCheck { wstring file; std::set<HWND> found; };
static BOOL CALLBACK collect(HWND wnd,LPARAM arg) {
  if(!IsWindowVisible(wnd)||GetWindow(wnd,GW_OWNER))return TRUE;
  WindowCheck &q=*reinterpret_cast<WindowCheck*>(arg);
  DWORD pid=0; GetWindowThreadProcessId(wnd,&pid);
  HANDLE h=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pid);
  if(h) {
    wchar_t path[1024]={}; DWORD size=1024;
    if(QueryFullProcessImageNameW(h,0,path,&size) && equal(nameOf(path),q.file)) q.found.insert(wnd);
    CloseHandle(h);
  }
  return TRUE;
}
int wmain(int argc,wchar_t **argv) {
  if(argc!=2) return 2;
  wstring op=argv[1],exe,args;
  if(op==L"--check") { std::puts("galama-launch"); return 0; }
  wchar_t sys[MAX_PATH]={},win[MAX_PATH]={};
  if(!GetSystemDirectoryW(sys,MAX_PATH)||!GetWindowsDirectoryW(win,MAX_PATH))return 3;
  if(op==L"notepad") exe=wstring(sys)+L"\\notepad.exe";
  else if(op==L"calculator") exe=wstring(sys)+L"\\calc.exe";
  else if(op==L"explorer") exe=wstring(win)+L"\\explorer.exe";
  else if(op==L"browser"||op==L"edge"||op==L"chrome"||op==L"firefox"){
    exe=webBrowser(op);
    auto base=nameOf(exe);
    if(equal(base,L"firefox.exe"))args=L" -new-window about:blank";
    else if(equal(base,L"iexplore.exe"))args=L" about:blank";
    else if(equal(base,L"chrome.exe")||equal(base,L"msedge.exe")||equal(base,L"brave.exe")||
      equal(base,L"opera.exe")||equal(base,L"vivaldi.exe")||equal(base,L"360se.exe")||equal(base,L"QQBrowser.exe"))
      args=L" --new-window about:blank";
    else return 4;
  } else return 2;
  if(exe.size()<5 || exe[1]!=L':' || exe[2]!=L'\\'|| exe.find(L'"')!=wstring::npos || !exists(exe))return 4;
  WindowCheck old{nameOf(exe),{}};
  EnumWindows(collect,reinterpret_cast<LPARAM>(&old));
  wstring cmd=L"\""+exe+L"\""+args;
  STARTUPINFOW si={};si.cb=sizeof(si);
  PROCESS_INFORMATION pi={};
  if(!CreateProcessW(exe.c_str(),cmd.data(),NULL,NULL,FALSE,0,NULL,win,&si,&pi))return 5;
  CloseHandle(pi.hThread);CloseHandle(pi.hProcess);
  bool visible=false;
  for(int k=0;k<55;k++){
    Sleep(120);
    WindowCheck current{old.file,{}};
    EnumWindows(collect,reinterpret_cast<LPARAM>(&current));
    for(auto hwnd:current.found) {
      if(!old.found.count(hwnd)) {
        std::printf("NEW|%ls\n",old.file.c_str());
        return 0;
      }
      if(hwnd==GetForegroundWindow())visible=true;
    }
    if(visible && k>=12)break;
  }
  std::printf("%s|%ls\n",visible?"ACTIVE":"REQUESTED",old.file.c_str());
  return 0;
}

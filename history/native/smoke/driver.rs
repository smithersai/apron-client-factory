// Fake data only. Each driver shares its private scratch directory with its own relaunches.
#[derive(Default)]
struct TrialStore;
impl TrialStore {
    fn new(_: &str) -> Self {Self}
    fn path(key:&str)->String {format!("test-{:x?}",key.as_bytes())}
}
impl contracts::SecretStore for TrialStore {
    fn save(&self,key:&str,bytes:&[u8])->Result<(),contracts::StoreError>{
        let path=Self::path(key);
        if bytes.is_empty() {
            std::fs::remove_file(path).map_err(|_|contracts::StoreError::Denied)
        } else {
            std::fs::write(path,bytes).map_err(|_|contracts::StoreError::Denied)
        }
    }
    fn load(&self,key:&str)->Result<Option<Vec<u8>>,contracts::StoreError>{
        if std::env::args().any(|v|v=="--denied"){return Err(contracts::StoreError::Denied)}
        match std::fs::read(Self::path(key)) {
            Ok(b)=>Ok(Some(b)),
            Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok(None),
            Err(_)=>Err(contracts::StoreError::Denied)
        }
    }
}

// Only the local NSMenu receives the event. No system-wide input is posted.
fn shortcut(a:App,key:&str,code:u16,flags:isize)->App {
    APP.with(|slot|*slot.borrow_mut()=Some(a));
    #[repr(C)]
    struct Point(f64,f64);
    unsafe {
        let event:unsafe extern "C" fn(Id,Id,usize,Point,usize,f64,isize,Id,Id,Id,bool,u16)->Id=ms();
        let e=event(class(c"NSEvent"),sel(c"keyEventWithType:location:modifierFlags:timestamp:windowNumber:context:characters:charactersIgnoringModifiers:isARepeat:keyCode:"),
            10,Point(0.,0.),flags as usize,1.,0,ptr::null_mut(),ns(key),ns(key),false,code);
        let dispatch:unsafe extern "C" fn(Id,Id,Id)->bool=ms();
        let bar=m(m(class(c"NSApplication"),c"sharedApplication"),c"mainMenu");
        assert!(dispatch(bar,sel(c"performKeyEquivalent:"),e),"unhandled menu key");
    }
    APP.with(|slot|slot.borrow_mut().take().unwrap())
}
fn main(){
    if std::env::args().any(|arg|arg=="--wire") {
        for line in std::fs::read_to_string("frames.ndjson").unwrap().lines() {
            println!("{}",contracts::encode(&contracts::decode(line).unwrap()));
        }
        return;
    }
    let _pool=m(class(c"NSAutoreleasePool"),c"new");
    let _app=m(class(c"NSApplication"),c"sharedApplication");
    let host=host();
    menu(_app,host);
    let store: &'static TrialStore=Box::leak(Box::new(TrialStore::default()));
    let (tx,rx)=mpsc::channel();
    let mut a=App{store,accounts:Accounts::open(TrialStore::default()),
        vm:ViewModel::new(store,AccountId::on_server("local","default")),
        composer:Composer::default(),views:window(host),status:Status::Failed("offline".into()),
        gen:0,cancel:None,out:None,tx,rx};
    refresh(&a);
    println!("{}",json!({"status":read(a.views.status),"replyEnabled":gi(a.views.reply,c"isEnabled")}));
    let endpoint="ws://127.0.0.1:48883/ws";
    let args:Vec<_>=std::env::args().collect();
    let restore=args.get(1).is_some_and(|s|s=="--restore");
    if args.get(1).is_some_and(|s|s=="--denied"||s=="--forgotten") {
        act(&mut a,RECONNECT);
        println!("{}",json!({"refused":a.gen==0 && a.out.is_none() && a.accounts.active().is_none()}));
        return;
    }
    if args.get(1).is_some_and(|s|s=="--ambiguous") {
        // Populate two fake profiles without starting either worker.
        for url in [endpoint,"ws://127.0.0.1:48883/other"] {
            a.accounts.add(url,accounts::Credential::Guest("Offline".into())).unwrap();
        }
        a.accounts=Accounts::open(TrialStore);
        assert_eq!(a.accounts.servers().len(),2);
        act(&mut a,RECONNECT);
        println!("{}",json!({"refused":a.gen==0 && a.out.is_none() && a.accounts.active().is_none()}));
        return;
    }
    if restore {
        assert_eq!(a.accounts.servers(),[endpoint]);
        act(&mut a,RECONNECT);
    } else {
        for id in ["one","two"] {
            a.vm.apply(RoomEvent::Frame(Frame::Notify{method:"message".into(),
                params:json!({"room_id":id,"message_id":id,"body":{"text":id}})}));
        }
        assert_eq!(a.vm.selected_index(),0);
        a=shortcut(a,"j",38,CMD);
        let next=a.vm.selected_index();
        a=shortcut(a,"k",40,CMD);
        println!("{}",json!({"next":next,"previous":a.vm.selected_index()}));
        let c=a.accounts.add(endpoint,accounts::Credential::Guest("RustSmoke".into())).unwrap();
        start(&mut a,c);
    }
    let mut ready=false;
    let mut clicked=false;
    for _ in 0..160 {
        tick(&mut a);
        if a.accounts.signed_in() && !ready{
            println!("{}",json!({"signedIn":read(a.views.status)}));ready=true;
        }
        if restore && ready {
            println!("{}",json!({"restored":a.accounts.active()==Some(endpoint),
                "resolvedAfterRestart":a.vm.is_resolved(&args[2]),"ownAfterRestart":a.vm.is_resolved(&args[3])}));
            assert!(a.accounts.forget(endpoint).unwrap());
            return;
        }
        if !clicked && read(a.views.history).contains("loopback from Swift"){
            println!("{}",json!({"incoming":read(a.views.history)}));
            a=shortcut(a,"r",15,CMD);
            assert!(a.composer.reply().is_some());
            a=shortcut(a,"\u{1b}",53,0);
            println!("{}",json!({"cancelled":a.composer.reply().is_none()}));
            a=shortcut(a,"r",15,CMD);
            assert!(a.composer.reply().is_some());
            refresh(&a);
            println!("{}",json!({"replyEnabled":gi(a.views.reply,c"isEnabled")}));
            set(a.views.composer,"loopback from Rust");
            act(&mut a,SEND);
            clicked=true;
        }
        if clicked && read(a.views.composer).is_empty(){
            println!("{}",json!({"acknowledged":true,"afterReply":read(a.views.history)}));
            a=shortcut(a,"d",2,CMD);refresh(&a);
            println!("{}",json!({"afterResolve":read(a.views.history)}));
            return;
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    println!("{}",json!({"timeout":read(a.views.status),"history":read(a.views.history),"draft":read(a.views.composer)}));
    std::process::exit(13)
}

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const types = { ".html":"text/html; charset=utf-8", ".js":"text/javascript", ".css":"text/css", ".svg":"image/svg+xml", ".png":"image/png", ".webp":"image/webp", ".jpg":"image/jpeg", ".webmanifest":"application/manifest+json" };
const server = http.createServer((request, response) => {
  const {pathname} = new URL(request.url, "http://localhost");
  if (pathname.startsWith("/api/")) return response.writeHead(200, {"Content-Type":"application/json"}).end('{"enabled":false}');
  const file = path.resolve(root, pathname === "/" ? "index.html" : pathname.slice(1));
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, {throwIfNoEntry:false})?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, {"Content-Type":types[path.extname(file)] || "application/octet-stream"});
  fs.createReadStream(file).pipe(response);
});
const opener = "Fotografar ou importar uma cifra";

async function exercise(browser, origin, mode) {
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:"reduce",serviceWorkers:mode==="offline"?"allow":"block"});
  try {
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route=>route.abort());
    await context.addInitScript(({origin,mode})=>{
      window.SIMPLIFICANDO_CIFRAS_CONFIG={API_BASE_URL:origin};
      window.cameraCalls=[];
      window.cameraStreams=[];
      const device=navigator.mediaDevices;
      if(mode==="native"){Object.defineProperty(device,"getUserMedia",{value:undefined});return;}
      const original=device.getUserMedia.bind(device);
      device.getUserMedia=constraints=>{
        cameraCalls.push({constraints,hasGesture:navigator.userActivation.isActive});
        return original(constraints).then(stream=>{
          cameraStreams.push(stream);
          if(mode==="late")return new Promise(resolve=>{window.releaseCamera=()=>resolve(stream);});
          return stream;
        });
      };
    },{origin,mode});
    if(mode==="offline"||mode==="late"||mode==="retry")await context.grantPermissions(["camera"],{origin});
    const page=await context.newPage(), errors=[], loads=[];
    page.setDefaultTimeout(15000);
    page.on("pageerror",error=>errors.push(error.message));
    page.on("request",request=>{if(/\/camera-capture\.js(?:\?|$)/.test(request.url()))loads.push(request.url());});
    if(mode==="denied"){
      const cdp=await context.newCDPSession(page);
      const {targetInfo:{browserContextId}}=await cdp.send("Target.getTargetInfo");
      await cdp.send("Browser.setPermission",{origin,browserContextId,permission:{name:"camera"},setting:"denied"});
    }
    if(mode==="retry"){
      let tries=0;
      await page.route("**/js/ai/camera-capture.js?*",route=>++tries===1?route.abort():route.continue());
    }
    await page.goto(origin);
    if(mode==="offline"){
      await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
      await context.setOffline(true);
      assert.ok((await page.reload({waitUntil:"domcontentloaded"})).fromServiceWorker());
    }
    await page.waitForFunction(()=>loginGateAuthReady);
    const guest=page.getByRole("button",{name:"Continuar sem login"});
    if(await guest.isVisible())await guest.click();
    assert.equal(await page.evaluate(()=>typeof window.roudyCameraCapture),"undefined");
    assert.deepEqual(loads,[],"abrir o PWA não executa o módulo de captura");
    assert.equal(await page.evaluate(()=>cameraCalls.length),0,"abrir o PWA não pede câmera");
    await page.evaluate(()=>openPrimarySearchTab());
    const button=page.getByRole("button",{name:opener});
    if(mode==="denied")assert.equal(await page.evaluate(async()=>(await navigator.permissions.query({name:"camera"})).state),"denied");
    await button.tap();
    const dialog=page.getByRole("dialog",{name:"Câmera",exact:true});
    if(mode==="retry"){
      await page.getByText("Não foi possível abrir a câmera. Tente novamente.",{exact:true}).waitFor();
      await page.waitForFunction(()=>cameraStreams.length===1&&cameraStreams[0].getTracks().every(track=>track.readyState==="ended"));
      assert.equal(await dialog.count(),0);
      await button.tap();
    }
    await dialog.waitFor();
    assert.equal(loads.length,mode==="retry"?2:1,"captura só é buscada após o toque");
    const firstCall=await page.evaluate(()=>cameraCalls[0]);
    if(mode!=="native"){
      assert.equal(firstCall.hasGesture,true);
      assert.equal(firstCall.constraints.audio,false);
      assert.equal(firstCall.constraints.video.facingMode.ideal,"environment");
    }
    if(mode==="offline"||mode==="retry"){
      await page.waitForFunction(()=>document.querySelector(".roudy-camera-video")?.videoWidth>0);
      await dialog.getByRole("button",{name:"Tirar foto"}).click();
      await dialog.getByRole("button",{name:"Usar foto"}).waitFor();
      const oldStreams=await page.evaluate(()=>cameraStreams.length);
      await dialog.getByRole("button",{name:"Tirar outra"}).click();
      try {
        await page.waitForFunction(count=>cameraStreams.length>count&&document.querySelector(".roudy-camera-video")?.srcObject===cameraStreams.at(-1),oldStreams);
      } catch(error) {
        const state=await page.evaluate(()=>({calls:cameraCalls.length,streams:cameraStreams.length,status:document.querySelector("[data-camera-status]")?.textContent}));
        throw new Error(`${mode}: "Tirar outra" não reabriu a câmera: ${JSON.stringify(state)}`,{cause:error});
      }
      await dialog.getByRole("button",{name:"Fechar câmera"}).click();
      await page.waitForFunction(()=>cameraStreams.every(stream=>stream.getTracks().every(track=>track.readyState==="ended")));
      const before=loads.length;
      await button.tap();
      await dialog.waitFor();
      assert.equal(loads.length,before,"reabertura não baixa novamente");
      await dialog.getByRole("button",{name:"Fechar câmera"}).click();
    } else if(mode==="denied"){
      await dialog.getByText(/Acesso à câmera bloqueado/).waitFor();
      assert.equal((await page.evaluate(()=>cameraCalls)).length,1);
      assert.equal(await dialog.locator("[data-camera-file]").isEnabled(),true);
      await dialog.locator("[data-camera-gallery]").setInputFiles({name:"cifra.png",mimeType:"image/png",buffer:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZFQAAAAASUVORK5CYII=","base64")});
      await dialog.getByRole("button",{name:"Usar foto"}).waitFor();
      await page.evaluate(()=>{window.aiHarmonicSummary={generateFiles:async files=>{window.cameraImported=files[0].name;}};});
      await dialog.getByRole("button",{name:"Usar foto"}).click();
      await dialog.waitFor({state:"hidden"});
      assert.equal(await page.evaluate(()=>window.cameraImported),"cifra.png");
      await page.locator("#roudy-search").waitFor({state:"hidden"});
    } else if(mode==="native"){
      await dialog.getByText(/prévia da câmera não está disponível/).waitFor();
      const chooserEvent=page.waitForEvent("filechooser");
      await dialog.getByRole("button",{name:"Tirar foto"}).click();
      const chooser=await chooserEvent;
      assert.equal(await chooser.element().getAttribute("capture"),"environment");
    } else if(mode==="late"){
      await page.waitForFunction(()=>typeof window.releaseCamera==="function");
      await dialog.getByRole("button",{name:"Fechar câmera"}).click();
      await page.evaluate(()=>window.releaseCamera());
      await page.waitForFunction(()=>cameraStreams[0].getTracks().every(track=>track.readyState==="ended"));
      assert.equal(await dialog.count(),0,"a câmera não reabre ao receber uma autorização atrasada");
    }
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}

(async()=>{
  let browser;
  try{
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_EXECUTABLE||undefined,args:["--use-fake-device-for-media-stream"]});
    const origin=`http://127.0.0.1:${server.address().port}`;
    for(const mode of ["offline","denied","native","late","retry"])await exercise(browser,origin,mode);
    console.log("camera-on-demand: OK (primeiro toque offline, permissões, galeria, câmera nativa, fechamento e nova tentativa)");
  } finally { await browser?.close();server.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});

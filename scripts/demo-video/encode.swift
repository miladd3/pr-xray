import Foundation;import ImageIO;import CoreGraphics;import AVFoundation
// enc mp4 dir out fps bitrate | enc gif dir out fps step width tol startSec endSec
let a=CommandLine.arguments
let files=try! FileManager.default.contentsOfDirectory(atPath:a[2]).filter{$0.hasSuffix(".png")}.sorted().map{a[2]+"/"+$0}
func img(_ f:String)->CGImage{let s=CGImageSourceCreateWithURL(URL(fileURLWithPath:f) as CFURL,nil)!;return CGImageSourceCreateImageAtIndex(s,0,nil)!}
let cs=CGColorSpace(name:CGColorSpace.sRGB)!;let url=URL(fileURLWithPath:a[3]);try? FileManager.default.removeItem(at:url)
let fps=Int(a[4])!
if a[1]=="mp4"{
 let w=try! AVAssetWriter(outputURL:url,fileType:.mp4);w.shouldOptimizeForNetworkUse=true
 let i=AVAssetWriterInput(mediaType:.video,outputSettings:[AVVideoCodecKey:AVVideoCodecType.h264,AVVideoWidthKey:1920,AVVideoHeightKey:1080,
  AVVideoColorPropertiesKey:[AVVideoColorPrimariesKey:AVVideoColorPrimaries_ITU_R_709_2,AVVideoTransferFunctionKey:AVVideoTransferFunction_ITU_R_709_2,AVVideoYCbCrMatrixKey:AVVideoYCbCrMatrix_ITU_R_709_2],
  AVVideoCompressionPropertiesKey:[AVVideoAverageBitRateKey:Int(a[5])!,AVVideoProfileLevelKey:AVVideoProfileLevelH264HighAutoLevel,AVVideoMaxKeyFrameIntervalKey:240]])
 i.expectsMediaDataInRealTime=false
 let ad=AVAssetWriterInputPixelBufferAdaptor(assetWriterInput:i,sourcePixelBufferAttributes:[kCVPixelBufferPixelFormatTypeKey as String:kCVPixelFormatType_32BGRA,kCVPixelBufferWidthKey as String:1920,kCVPixelBufferHeightKey as String:1080])
 w.add(i);w.startWriting();w.startSession(atSourceTime:.zero)
 for(n,f)in files.enumerated(){autoreleasepool{while !i.isReadyForMoreMediaData{usleep(2000)}
  var pb:CVPixelBuffer?;CVPixelBufferPoolCreatePixelBuffer(nil,ad.pixelBufferPool!,&pb);CVPixelBufferLockBaseAddress(pb!,[])
  let c=CGContext(data:CVPixelBufferGetBaseAddress(pb!),width:1920,height:1080,bitsPerComponent:8,bytesPerRow:CVPixelBufferGetBytesPerRow(pb!),space:cs,bitmapInfo:CGImageAlphaInfo.noneSkipFirst.rawValue|CGBitmapInfo.byteOrder32Little.rawValue)!
  c.draw(img(f),in:CGRect(x:0,y:0,width:1920,height:1080));CVPixelBufferUnlockBaseAddress(pb!,[])
  if !ad.append(pb!,withPresentationTime:CMTime(value:Int64(n),timescale:Int32(fps))){print("fail",w.error as Any)}}}
 i.markAsFinished();let g=DispatchSemaphore(value:0);w.finishWriting{g.signal()};g.wait();if w.status != .completed{print("mp4 failed",w.error as Any);exit(1)}
}else{
 let step=Int(a[5])!,W=Int(a[6])!,H=W*9/16,tol=Int(a[7])!,N=W*H
 let sel=stride(from:Int(Double(a[8])!*Double(fps)),to:min(files.count,Int(Double(a[9])!*Double(fps))),by:step).map{files[$0]}
 func px(_ f:String)->[UInt8]{var b=[UInt8](repeating:0,count:N*4);b.withUnsafeMutableBytes{p in let c=CGContext(data:p.baseAddress,width:W,height:H,bitsPerComponent:8,bytesPerRow:W*4,space:cs,bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue)!;c.interpolationQuality = .high;c.draw(img(f),in:CGRect(x:0,y:0,width:W,height:H))};return b}
 // global palette: median cut over a 5-bit histogram
 var hist=[Int](repeating:0,count:32768),sum=[[Int]](repeating:[0,0,0],count:32768)
 for k in stride(from:0,to:sel.count,by:6){let b=autoreleasepool{px(sel[k])};for i in 0..<N{let r=Int(b[i*4]),g=Int(b[i*4+1]),l=Int(b[i*4+2]);let q=(r>>3)<<10|(g>>3)<<5|l>>3;hist[q]+=1;sum[q][0]+=r;sum[q][1]+=g;sum[q][2]+=l}}
 struct P{var c:[Int];var n:Double}
 var boxes=[(0..<32768).filter{hist[$0]>0}.map{q in P(c:sum[q].map{$0/hist[q]},n:pow(Double(hist[q]),0.5))}]
 func cost(_ b:[P])->(Double,Int){var best=(0.0,0);let t=b.reduce(0){$0+$1.n};for ch in 0..<3{let m=b.reduce(0){$0+$1.n*Double($1.c[ch])}/t;let v=b.reduce(0){$0+$1.n*pow(Double($1.c[ch])-m,2)};if v>best.0{best=(v,ch)}};return best}
 while boxes.count<255{let cs=boxes.map(cost);let k=cs.indices.max{cs[$0].0<cs[$1].0}!;if cs[k].0<=0{break}
  let s=boxes[k].sorted{$0.c[cs[k].1]<$1.c[cs[k].1]};let t=s.reduce(0){$0+$1.n};let m=s.reduce(0){$0+$1.n*Double($1.c[cs[k].1])}/t
  let l=s.filter{Double($0.c[cs[k].1])<=m},r=s.filter{Double($0.c[cs[k].1])>m};if l.isEmpty||r.isEmpty{break};boxes[k]=l;boxes.append(r)}
 var pal=boxes.map{b->[Int] in let t=b.reduce(0){$0+$1.n};return(0..<3).map{ch in Int((b.reduce(0){$0+$1.n*Double($1.c[ch])}/t).rounded())}}
 for k in [[255,255,255],[43,63,207],[21,23,27],[16,18,21]]{let i=pal.indices.min{a,b in zip(pal[a],k).reduce(0){$0+($1.0-$1.1)*($1.0-$1.1)}<zip(pal[b],k).reduce(0){$0+($1.0-$1.1)*($1.0-$1.1)}}!;pal[i]=k}
 var lut=[UInt8](repeating:0,count:1<<18)
 for q in 0..<(1<<18){let r=(q>>12)*255/63,g=((q>>6)&63)*255/63,b=(q&63)*255/63;var bd=Int.max;for(i,p)in pal.enumerated(){let d=(p[0]-r)*(p[0]-r)*3+(p[1]-g)*(p[1]-g)*5+(p[2]-b)*(p[2]-b)*2;if d<bd{bd=d;lut[q]=UInt8(i)}}}
 while pal.count<256{pal.append([0,0,0])}
 var o=[UInt8]("GIF89a".utf8);func u16(_ v:Int){o.append(UInt8(v&255));o.append(UInt8(v>>8))}
 u16(W);u16(H);o += [0xF7,0,0];for p in pal{o += p.map{UInt8($0)}};o += [0x21,0xFF,11]+[UInt8]("NETSCAPE2.0".utf8)+[3,1,0,0,0]
 func lzw(_ d:[UInt8]){o.append(8);var buf=[UInt8](),acc=0,nb=0,size=9,next=258;var tab=[Int16](repeating:-1,count:4096*256)
  func put(_ c:Int){acc|=c<<nb;nb+=size;while nb>=8{buf.append(UInt8(acc&255));acc>>=8;nb-=8}}
  put(256);var cur=Int(d[0])
  for i in 1..<d.count{let k=cur<<8|Int(d[i]);if tab[k]>=0{cur=Int(tab[k])}else{put(cur);if next<4096{tab[k]=Int16(next);next+=1;if next>(1<<size)&&size<12{size+=1}}else{put(256);for j in tab.indices{tab[j] = -1};size=9;next=258};cur=Int(d[i])}}
  put(cur);put(257);if nb>0{buf.append(UInt8(acc&255))}
  var i=0;while i<buf.count{let n=min(255,buf.count-i);o.append(UInt8(n));o += buf[i..<i+n];i+=n};o.append(0)}
 var shown=[UInt8](repeating:0,count:N*4),shIdx=[UInt8](repeating:255,count:N)
 var lastDelay = -1,written=0
 let cd=100*step/fps
 for(k,f)in sel.enumerated(){autoreleasepool{let b=px(f);var idx=[UInt8](repeating:255,count:N);var x0=W,y0=H,x1 = -1,y1 = -1
  for i in 0..<N{let r=Int(b[i*4]),g=Int(b[i*4+1]),l=Int(b[i*4+2]);let c=lut[(r>>2)<<12|(g>>2)<<6|l>>2]
   if k>0{if c==shIdx[i]{continue};if abs(r-Int(shown[i*4]))+abs(g-Int(shown[i*4+1]))+abs(l-Int(shown[i*4+2]))<=tol{continue}}
   idx[i]=c;shIdx[i]=c;for j in 0..<3{shown[i*4+j]=UInt8(pal[Int(c)][j])};let x=i%W,y=i/W;x0=min(x0,x);x1=max(x1,x);y0=min(y0,y);y1=max(y1,y)}
  if x1<0{let v=Int(o[lastDelay])|Int(o[lastDelay+1])<<8;let n=v+cd;o[lastDelay]=UInt8(n&255);o[lastDelay+1]=UInt8(n>>8);return}
  o += [0x21,0xF9,4,0x05];lastDelay=o.count;u16(cd);o += [255,0];o.append(0x2C);let w=x1-x0+1,h=y1-y0+1;u16(x0);u16(y0);u16(w);u16(h);o.append(0)
  var d=[UInt8]();d.reserveCapacity(w*h);for y in y0...y1{d += idx[(y*W+x0)...(y*W+x1)]};lzw(d);written+=1}}
 o.append(0x3B);try! Data(o).write(to:url);print("gif",written,"frames",o.count/1024,"KB")
}

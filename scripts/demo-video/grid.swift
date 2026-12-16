import Foundation;import ImageIO;import CoreGraphics;import UniformTypeIdentifiers
let a=CommandLine.arguments;let fs=try! FileManager.default.contentsOfDirectory(atPath:a[1]).filter{$0.hasSuffix(".png")}.sorted()
let cols=3,w=640,h=360,rows=(fs.count+cols-1)/cols
let c=CGContext(data:nil,width:w*cols,height:h*rows,bitsPerComponent:8,bytesPerRow:0,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue)!
c.interpolationQuality = .high
for(i,f)in fs.enumerated(){let s=CGImageSourceCreateWithURL(URL(fileURLWithPath:a[1]+"/"+f) as CFURL,nil)!;c.draw(CGImageSourceCreateImageAtIndex(s,0,nil)!,in:CGRect(x:(i%cols)*w,y:(rows-1-i/cols)*h,width:w-4,height:h-4))}
let d=CGImageDestinationCreateWithURL(URL(fileURLWithPath:a[2]) as CFURL,UTType.png.identifier as CFString,1,nil)!;CGImageDestinationAddImage(d,c.makeImage()!,nil);CGImageDestinationFinalize(d)
